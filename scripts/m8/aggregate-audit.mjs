import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import {
  releaseCandidateIdentity,
  releaseCandidateManifestV1Schema,
  releaseVersionMatchesChannel,
} from "@onepix/release/identity";
import { parse as parseYaml } from "yaml";

import { canonicalJson, writeCanonicalJsonAtomic } from "../release/canonical-json.mjs";
import { assertReleaseObservationSafe } from "../release/release-environment.mjs";
import {
  m8TrustedTargets,
  parseM8GitHubEvidence,
  validateM8TrustedTargetSet,
  writeM8AttestationChecksums,
} from "./trusted-evidence.mjs";

export const m8LocalPhaseOrder = Object.freeze([
  "formatting",
  "typecheck",
  "release-contracts",
  "supply-chain",
  "update-fixture",
  "recovery-drills",
  "paired-performance",
  "long-run-stability",
  "build",
  "package-current",
  "lifecycle-current",
  "production-scan",
]);

const maximumEvidenceAgeMs = 24 * 60 * 60 * 1_000;
const maximumFutureSkewMs = 5 * 60 * 1_000;
const digestPattern = /^[a-f0-9]{64}$/u;
const execFileAsync = promisify(execFile);

function fail(message) {
  throw new TypeError(message);
}

function plainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, keys, label) {
  if (
    !plainRecord(value) ||
    Object.keys(value).sort().join("\n") !== [...keys].sort().join("\n")
  ) {
    fail(`M8 ${label} is invalid`);
  }
  return value;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function digest(value, label) {
  if (typeof value !== "string" || !digestPattern.test(value)) {
    fail(`M8 ${label} digest is invalid`);
  }
  return value;
}

function timestamp(value, label) {
  if (
    typeof value !== "string" ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  ) {
    fail(`M8 ${label} timestamp is invalid`);
  }
  return value;
}

function assertFresh(value, now) {
  const created = Date.parse(value);
  const current = now.getTime();
  if (
    !Number.isFinite(current) ||
    created < current - maximumEvidenceAgeMs ||
    created > current + maximumFutureSkewMs
  ) {
    fail("M8 aggregate trusted evidence is stale or has an invalid clock");
  }
}

function parseLocalGate(value, candidateSha) {
  exactKeys(value, [
    "candidate_sha",
    "local_status",
    "phases",
    "schema_version",
    "trusted_status",
  ], "local gate evidence");
  if (
    value.candidate_sha !== candidateSha ||
    value.local_status !== "LOCAL_PASS" ||
    value.schema_version !== 1 ||
    value.trusted_status !== "TRUSTED_DEFERRED" ||
    !Array.isArray(value.phases) ||
    value.phases.length !== m8LocalPhaseOrder.length
  ) {
    fail("M8 local gate evidence is incomplete");
  }
  for (const [index, phase] of value.phases.entries()) {
    exactKeys(phase, ["phase", "status"], "local gate phase");
    if (phase.phase !== m8LocalPhaseOrder[index] || phase.status !== "PASS") {
      fail("M8 local gate phase order or status is invalid");
    }
  }
  return Object.freeze(structuredClone(value));
}

function parsePriorEvidence(value) {
  exactKeys(value, [
    "m3_sha256",
    "m4_sha256",
    "m5_sha256",
    "m6_sha256",
    "m7_sha256",
  ], "prior migration evidence");
  return Object.freeze(Object.fromEntries(
    Object.entries(value).map(([key, valueDigest]) => [key, digest(valueDigest, key)]),
  ));
}

function aggregateAttestationSubjects(targetDigests) {
  return Object.freeze(m8TrustedTargets.map((target) => Object.freeze({
    name: `trusted/${target}.json`,
    sha256: targetDigests[target],
  })));
}

export function createM8AggregateAudit(input) {
  const candidate = releaseCandidateManifestV1Schema.parse(input.candidate_manifest);
  const createdAt = timestamp(input.created_at, "aggregate");
  const targets = validateM8TrustedTargetSet(input.target_records, {
    candidate_manifest: candidate,
    now: new Date(createdAt),
  });
  const localGate = parseLocalGate(input.local_gate, candidate.candidate_sha);
  const targetDigests = Object.freeze(Object.fromEntries(targets.map((record) => [
    record.runtime_target,
    sha256(`${canonicalJson(record)}\n`),
  ])));
  const record = Object.freeze({
    attestation_subjects: aggregateAttestationSubjects(targetDigests),
    candidate_sha: candidate.candidate_sha,
    channel: candidate.channel,
    created_at: createdAt,
    github: parseM8GitHubEvidence(
      input.github,
      "aggregate-audit",
      candidate.candidate_sha,
    ),
    local_gate_sha256: sha256(canonicalJson(localGate)),
    local_status: "LOCAL_PASS",
    prior_evidence: parsePriorEvidence(input.prior_evidence),
    release_identity_sha256: releaseCandidateIdentity(candidate),
    schema_version: 1,
    status: "PASS",
    target_record_sha256: targetDigests,
    targets: m8TrustedTargets,
    trusted_status: "TRUSTED_PASS",
    version: candidate.version,
  });
  assertReleaseObservationSafe(record);
  return record;
}

export function validateM8AggregateAudit(value, options) {
  exactKeys(value, [
    "attestation_subjects",
    "candidate_sha",
    "channel",
    "created_at",
    "github",
    "local_gate_sha256",
    "local_status",
    "prior_evidence",
    "release_identity_sha256",
    "schema_version",
    "status",
    "target_record_sha256",
    "targets",
    "trusted_status",
    "version",
  ], "aggregate trusted audit");
  if (
    value.schema_version !== 1 ||
    value.status !== "PASS" ||
    value.local_status !== "LOCAL_PASS" ||
    value.trusted_status !== "TRUSTED_PASS"
  ) {
    fail("M8 aggregate trusted audit status is invalid");
  }
  const expected = createM8AggregateAudit({
    candidate_manifest: options.candidate_manifest,
    created_at: value.created_at,
    github: value.github,
    local_gate: options.local_gate,
    prior_evidence: value.prior_evidence,
    target_records: options.target_records,
  });
  if (canonicalJson(value) !== canonicalJson(expected)) {
    fail("M8 aggregate attestation, digest, or identity evidence is invalid");
  }
  assertFresh(value.created_at, options.now ?? new Date());
  return expected;
}

export function assertM8DispatchPolicy(value) {
  exactKeys(value, [
    "environment",
    "inputs",
    "ref",
    "repository",
    "sha",
    "tag_sha",
  ], "workflow dispatch context");
  exactKeys(value.inputs, [
    "approve_paid_media_smoke",
    "approve_signing_distribution",
    "candidate_sha",
    "channel",
    "version",
  ], "workflow dispatch inputs");
  const candidate = value.inputs.candidate_sha;
  if (
    value.repository !== "OnePix-ai/onePix" ||
    value.ref !== "refs/heads/main" ||
    value.environment !== "onepix-release-approval" ||
    typeof candidate !== "string" ||
    !/^[a-f0-9]{40}$/u.test(candidate) ||
    value.sha !== candidate ||
    value.tag_sha !== candidate ||
    value.inputs.approve_signing_distribution !== true ||
    typeof value.inputs.approve_paid_media_smoke !== "boolean" ||
    (value.inputs.channel !== "rc" && value.inputs.channel !== "stable") ||
    typeof value.inputs.version !== "string" ||
    !releaseVersionMatchesChannel(value.inputs.version, value.inputs.channel)
  ) {
    fail("M8 protected workflow dispatch identity or approval is invalid");
  }
  return Object.freeze({
    candidate_sha: candidate,
    channel: value.inputs.channel,
    version: value.inputs.version,
  });
}

function runSource(job) {
  if (!Array.isArray(job?.steps)) fail("M8 workflow job steps are invalid");
  return job.steps.map((step) => typeof step?.run === "string" ? step.run : "").join("\n");
}

const maximumCommandSourceLength = 16_384;
const maximumCommandLines = 256;
const maximumCommandSegments = 256;
const maximumCommandWords = 256;
const maximumCommandWordLength = 4_096;
const maximumWrapperDepth = 8;

function unsupportedCommand() {
  fail(
    "M8 protected package, aggregate, or publication command or shell syntax is unsupported",
  );
}

function shellSegments(source, allowControlOperators = false) {
  if (typeof source !== "string" || source.length > maximumCommandSourceLength) {
    unsupportedCommand();
  }
  const lines = source.split(/\r?\n/u);
  if (lines.length > maximumCommandLines) unsupportedCommand();
  const segments = [];
  for (const line of lines) {
    let quote;
    let escaped = false;
    let start = 0;
    let end = line.length;
    for (let index = 0; index < line.length; index += 1) {
      const character = line[index];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (character === "\\" && quote !== "'") {
        escaped = true;
        continue;
      }
      if (quote !== undefined) {
        if (character === quote) quote = undefined;
        continue;
      }
      if (character === "'" || character === '"') {
        quote = character;
        continue;
      }
      if (character === "#" && (index === 0 || /\s/u.test(line[index - 1]))) {
        end = index;
        break;
      }
      if (
        character === "`" ||
        (character === "$" && line[index + 1] === "(") ||
        character === "(" ||
        character === ")" ||
        character === "<" ||
        character === ">"
      ) {
        unsupportedCommand();
      }
      if (character === ";" || character === "|" || character === "&") {
        if (!allowControlOperators) unsupportedCommand();
        const segment = line.slice(start, index).trim();
        if (segment.length > 0) segments.push(segment);
        while (line[index + 1] === character) index += 1;
        start = index + 1;
      }
    }
    if (quote !== undefined || escaped) unsupportedCommand();
    const segment = line.slice(start, end).trim();
    if (segment.length > 0) segments.push(segment);
    if (segments.length > maximumCommandSegments) unsupportedCommand();
  }
  return segments;
}

function shellWords(segment) {
  if (segment.length > maximumCommandSourceLength) unsupportedCommand();
  const words = [];
  let quote;
  let escaped = false;
  let word = "";
  let wordStarted = false;
  const finish = () => {
    if (word.length > maximumCommandWordLength) unsupportedCommand();
    if (wordStarted) words.push(word);
    word = "";
    wordStarted = false;
    if (words.length > maximumCommandWords) unsupportedCommand();
  };
  for (const character of segment) {
    if (escaped) {
      word += character;
      wordStarted = true;
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      escaped = true;
      wordStarted = true;
      continue;
    }
    if (quote !== undefined) {
      if (character === quote) quote = undefined;
      else word += character;
      wordStarted = true;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      wordStarted = true;
    } else if (/\s/u.test(character)) {
      finish();
    } else {
      word += character;
      wordStarted = true;
    }
    if (word.length > maximumCommandWordLength) unsupportedCommand();
  }
  if (quote !== undefined || escaped) unsupportedCommand();
  finish();
  return words;
}

function executableSegments(job) {
  if (!Array.isArray(job?.steps)) fail("M8 workflow job steps are invalid");
  if (job.steps.length > maximumCommandSegments) unsupportedCommand();
  const segments = job.steps.flatMap((step) => typeof step?.run === "string"
    ? shellSegments(step.run)
    : []);
  if (segments.length > maximumCommandSegments) unsupportedCommand();
  return segments;
}

function commandName(value) {
  return value.replaceAll("\\", "/").split("/").at(-1)?.replace(/\.exe$/iu, "").toLowerCase();
}

function isEnvironmentAssignment(value) {
  return /^[A-Za-z_][A-Za-z0-9_]*=/u.test(value);
}

function nestedCommandSegments(source) {
  return shellSegments(source, true);
}

function createsSymbolicLink(segment, depth = 0) {
  return commandCreatesSymbolicLink(shellWords(segment), depth);
}

function commandCreatesSymbolicLink(inputWords, depth) {
  if (depth >= maximumWrapperDepth || inputWords.length > maximumCommandWords) {
    unsupportedCommand();
  }
  let words = inputWords;
  while (words.length > 0 && isEnvironmentAssignment(words[0])) {
    words = words.slice(1);
  }
  if (words.length === 0) return false;
  const first = commandName(words[0]);

  if (first === "env") {
    let index = 1;
    while (index < words.length) {
      const word = words[index];
      if (isEnvironmentAssignment(word)) {
        index += 1;
      } else if (["-i", "--ignore-environment", "-"].includes(word)) {
        index += 1;
      } else if (["-u", "--unset", "-C", "--chdir"].includes(word)) {
        const operand = words[index + 1];
        if (
          operand === undefined ||
          (word !== "-C" && word !== "--chdir" &&
            !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(operand))
        ) {
          unsupportedCommand();
        }
        index += 2;
      } else if (/^--unset=[A-Za-z_][A-Za-z0-9_]*$/u.test(word) ||
        /^--chdir=.+/u.test(word)) {
        index += 1;
      } else if (["-S", "--split-string"].includes(word) ||
        /^--split-string=.+/u.test(word)) {
        const attached = word.startsWith("--split-string=");
        const payload = attached
          ? word.slice("--split-string=".length)
          : words[index + 1];
        if (payload === undefined || payload.length === 0) unsupportedCommand();
        const splitSegments = shellSegments(payload);
        if (splitSegments.length !== 1) unsupportedCommand();
        const splitWords = shellWords(splitSegments[0]);
        if (splitWords.length === 0) unsupportedCommand();
        return commandCreatesSymbolicLink([
          "env",
          ...splitWords,
          ...words.slice(index + (attached ? 1 : 2)),
        ], depth + 1);
      } else if (word === "--") {
        index += 1;
        break;
      } else if (word.startsWith("-")) {
        unsupportedCommand();
      } else {
        break;
      }
    }
    if (index >= words.length) unsupportedCommand();
    return commandCreatesSymbolicLink(words.slice(index), depth + 1);
  }

  if (first === "command") {
    let index = 1;
    while (words[index] === "-p") index += 1;
    if (words[index] === "--") index += 1;
    if (words[index]?.startsWith("-") || index >= words.length) unsupportedCommand();
    return commandCreatesSymbolicLink(words.slice(index), depth + 1);
  }

  if (first === "nice") {
    let index = 1;
    while (index < words.length) {
      const word = words[index];
      if (word === "--") {
        index += 1;
        break;
      }
      if (word === "-n" || word === "--adjustment") {
        if (!/^[+-]?\d+$/u.test(words[index + 1] ?? "")) unsupportedCommand();
        index += 2;
      } else if (/^--adjustment=[+-]?\d+$/u.test(word) || /^-\d+$/u.test(word)) {
        index += 1;
      } else if (word.startsWith("-")) {
        unsupportedCommand();
      } else {
        break;
      }
    }
    if (index >= words.length) unsupportedCommand();
    return commandCreatesSymbolicLink(words.slice(index), depth + 1);
  }

  if (first === "nohup") {
    let index = 1;
    if (words[index] === "--") index += 1;
    if (words[index]?.startsWith("-") || index >= words.length) unsupportedCommand();
    return commandCreatesSymbolicLink(words.slice(index), depth + 1);
  }

  if (["sudo", "xargs"].includes(first)) unsupportedCommand();

  if (["bash", "dash", "sh", "zsh"].includes(first)) {
    let index = 1;
    while (["-e", "-u", "-x"].includes(words[index])) index += 1;
    const commandOption = words[index] ?? "";
    if (!/^-[eux]*c[eux]*$/u.test(commandOption) ||
      [...commandOption].filter((character) => character === "c").length !== 1 ||
      words[index + 1] === undefined) {
      unsupportedCommand();
    }
    return nestedCommandSegments(words[index + 1])
        .some((nested) => createsSymbolicLink(nested, depth + 1));
  }

  if (["powershell", "pwsh"].includes(first)) {
    let index = 1;
    while (["-nologo", "-noprofile", "-noninteractive"].includes(
      words[index]?.toLowerCase(),
    )) {
      index += 1;
    }
    if (!["-c", "-command", "/c"].includes(words[index]?.toLowerCase()) ||
      words[index + 1] === undefined) {
      unsupportedCommand();
    }
    return nestedCommandSegments(words.slice(index + 1).join(" "))
      .some((nested) => createsSymbolicLink(nested, depth + 1));
  }

  if (first === "cmd") {
    if (!["/c", "-c"].includes(words[1]?.toLowerCase()) ||
      words[2] === undefined) {
      unsupportedCommand();
    }
    return nestedCommandSegments(words.slice(2).join(" "))
      .some((nested) => createsSymbolicLink(nested, depth + 1));
  }

  if (first === "ln") {
    return words.slice(1).some((word) =>
      word === "--symbolic" ||
      word === "--symbolic-link" ||
      /^-[^-]*s[A-Za-z]*$/u.test(word)
    );
  }
  if (first === "mklink") return true;
  if (["new-item", "ni"].includes(first)) {
    return words.some((word, index) =>
      /^-(?:itemtype|type)(?::|=)symboliclink$/iu.test(word) ||
      (["-itemtype", "-type"].includes(word.toLowerCase()) &&
        words[index + 1]?.toLowerCase() === "symboliclink")
    );
  }
  if (first === "node") nodeScriptInvocation(words);
  return false;
}

function executableCommands(job) {
  return executableSegments(job).map((segment) => shellWords(segment));
}

function normalizedPathArgument(value) {
  return value.replaceAll("\\", "/").replace(/^\.\//u, "");
}

function nodeScriptInvocation(words) {
  let index = 1;
  let sawImport = false;
  while (index < words.length && words[index].startsWith("-")) {
    const word = words[index];
    let loader;
    if (word === "--import") {
      loader = words[index + 1];
      index += 2;
    } else if (word.startsWith("--import=")) {
      loader = word.slice("--import=".length);
      index += 1;
    } else {
      unsupportedCommand();
    }
    if (
      sawImport ||
      normalizedPathArgument(loader ?? "") !==
        "scripts/register-typescript-relative-loader.mjs"
    ) {
      unsupportedCommand();
    }
    sawImport = true;
  }
  if (words[index] === undefined) unsupportedCommand();
  return Object.freeze({
    arguments: Object.freeze(words.slice(index + 1)),
    script: normalizedPathArgument(words[index]),
  });
}

function isNodeScriptCommand(words, script, subcommand) {
  if (commandName(words[0] ?? "") !== "node") return false;
  const invocation = nodeScriptInvocation(words);
  return invocation.script === script &&
    (subcommand === undefined || invocation.arguments[0] === subcommand);
}

function isExactPnpmCommand(words, expected) {
  return commandName(words[0] ?? "") === "pnpm" &&
    canonicalJson(words.slice(1)) === canonicalJson(expected);
}

function isGhCommand(words, noun, verb) {
  return commandName(words[0] ?? "") === "gh" &&
    words[1] === noun && words[2] === verb;
}

function commandIndexes(commands, predicates) {
  let offset = 0;
  return predicates.map((predicate) => {
    const relativeIndex = commands.slice(offset).findIndex(predicate);
    if (relativeIndex < 0) return -1;
    const index = offset + relativeIndex;
    offset = index + 1;
    return index;
  });
}

function stepHasExecutableCommand(step, predicate) {
  if (typeof step?.run !== "string") return false;
  return nestedCommandSegments(step.run)
    .map((segment) => shellWords(segment))
    .some(predicate);
}

function hasLegacyEnvironment(value) {
  if (Array.isArray(value)) return value.some(hasLegacyEnvironment);
  if (!plainRecord(value)) return false;
  return Object.entries(value).some(([key, nested]) =>
    key === "PIXELLE_REFERENCE_ROOT" || hasLegacyEnvironment(nested)
  );
}

function assertCheckoutAndShellPolicy(jobs) {
  for (const [jobId, job] of Object.entries(jobs)) {
    if (!Array.isArray(job?.steps)) fail("M8 workflow job steps are invalid");
    const checkouts = job.steps.filter((step) =>
      typeof step?.uses === "string" && step.uses.startsWith("actions/checkout@")
    );
    if (checkouts.length !== 1 || Object.hasOwn(checkouts[0]?.with ?? {}, "repository")) {
      fail(`M8 ${jobId} must use exactly one local checkout without a repository override`);
    }
    if (executableSegments(job).some((segment) => createsSymbolicLink(segment))) {
      fail(`M8 ${jobId} cannot create symbolic links`);
    }
  }
}

function uses(job, actionPrefix) {
  return job.steps.some((step) =>
    typeof step?.uses === "string" && step.uses.startsWith(actionPrefix)
  );
}

function attestationInputs(job) {
  return job.steps
    .filter((step) =>
      typeof step?.uses === "string" && step.uses.startsWith("actions/attest@")
    )
    .map((step) => step.with);
}

function exactNeeds(job, expected) {
  const values = typeof job?.needs === "string" ? [job.needs] : job?.needs;
  return Array.isArray(values) && canonicalJson(values) === canonicalJson(expected);
}

function exactMapping(value, expected) {
  return plainRecord(value) && canonicalJson(value) === canonicalJson(expected);
}

function orderedStepIndexes(indexes) {
  return indexes.every((index, position) =>
    index >= 0 && (position === 0 || index > indexes[position - 1])
  );
}

function assertPinnedActions(jobs) {
  for (const job of jobs) {
    if (!Array.isArray(job?.steps)) fail("M8 workflow job steps are invalid");
    for (const step of job.steps) {
      if (
        typeof step?.uses === "string" &&
        !/^[a-z0-9_.-]+\/[a-z0-9_./-]+@[a-f0-9]{40}$/iu.test(step.uses)
      ) {
        fail("M8 workflow actions must be pinned to an exact commit SHA");
      }
    }
  }
}

function noRebuild(job, label) {
  if (
    /electron-builder|\bpnpm\s+(?:--filter\s+\S+\s+)?build\b|\bpackage(?::|\s)|\bnpm\s+run\s+build\b/iu
      .test(runSource(job))
  ) {
    fail(`M8 ${label} cannot rebuild verified release bytes`);
  }
}

const protectedWorkflowDispatchInputs = Object.freeze({
  approve_paid_media_smoke: Object.freeze({
    default: false,
    description: "Approve one paid DashScope video release-candidate smoke",
    required: true,
    type: "boolean",
  }),
  approve_signing_distribution: Object.freeze({
    default: false,
    description: "Confirm this exact candidate is legally approved for public distribution",
    required: true,
    type: "boolean",
  }),
  candidate_sha: Object.freeze({
    description: "Exact main-branch commit SHA approved for public distribution",
    required: true,
    type: "string",
  }),
  channel: Object.freeze({
    description: "Release channel (rc or stable)",
    required: true,
    type: "string",
  }),
  version: Object.freeze({
    description: "Semantic version for this release",
    required: true,
    type: "string",
  }),
});

export function assertM8WorkflowPolicy(value) {
  if (!plainRecord(value) || !plainRecord(value.on) || !plainRecord(value.jobs)) {
    fail("M8 workflow root is invalid");
  }
  if (
    Object.keys(value.on).join("\n") !== "workflow_dispatch" ||
    !plainRecord(value.on.workflow_dispatch?.inputs) ||
    !exactMapping(value.permissions, { contents: "read" })
  ) {
    fail("M8 workflow must be one protected manual dispatch with read-only root permissions");
  }
  if (!exactMapping(value.env, {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.autocrlf",
    GIT_CONFIG_VALUE_0: "false",
  })) {
    fail("M8 workflow root environment is invalid");
  }
  if (!exactMapping(value.on.workflow_dispatch.inputs, protectedWorkflowDispatchInputs)) {
    fail("M8 workflow dispatch inputs are invalid");
  }
  const jobIds = Object.keys(value.jobs);
  if (jobIds.join("\n") !== [
    "local-audit",
    "package-target",
    "real-media",
    "aggregate-audit",
    "publish",
  ].join("\n")) {
    fail("M8 workflow job responsibilities are not consolidated");
  }
  if (hasLegacyEnvironment(value)) {
    fail("M8 workflow cannot contain the legacy repository environment");
  }
  assertCheckoutAndShellPolicy(value.jobs);
  const localJob = value.jobs["local-audit"];
  const localRuns = runSource(localJob);
  if (
    !exactMapping(localJob.permissions, { contents: "read" }) ||
    !/aggregate-audit\.mjs\s+assert-dispatch\b/u.test(localRuns) ||
    !/\brelease:candidate\b/u.test(localRuns) ||
    !localJob.steps.some((step) =>
      typeof step?.run === "string" &&
      step.run.replace(/\r\n/gu, "\n").replace(/\n$/u, "") ===
        "pnpm m8:gate\npnpm m8:audit"
    ) ||
    !uses(localJob, "actions/upload-artifact@")
  ) {
    fail("M8 local audit must verify dispatch, candidate, local gate, and audit");
  }
  const packageJob = value.jobs["package-target"];
  const matrix = packageJob?.strategy?.matrix?.include;
  const expectedMatrix = [
    {
      package_script: "mac:x64",
      runner: "macos-15-intel",
      runtime_target: "darwin-x64",
    },
    {
      package_script: "mac:arm64",
      runner: "macos-15",
      runtime_target: "darwin-arm64",
    },
    {
      package_script: "win:x64",
      runner: "windows-2025",
      runtime_target: "win32-x64",
    },
  ];
  if (
    packageJob.environment !== "onepix-release-approval" ||
    !exactNeeds(packageJob, ["local-audit"]) ||
    !exactMapping(packageJob.permissions, {
      attestations: "write",
      contents: "read",
      "id-token": "write",
    }) ||
    !Array.isArray(matrix) ||
    canonicalJson(matrix) !== canonicalJson(expectedMatrix)
  ) {
    fail(
      "M8 package matrix requires exact target, runner, script, permissions, dependency, and approval mappings",
    );
  }
  const packageCommands = executableCommands(packageJob);
  const packageStagePredicates = [
    (words) => isExactPnpmCommand(words, ["--filter", "@onepix/desktop", "build"]),
    (words) => isExactPnpmCommand(words, [
      "package:release:${{",
      "matrix.package_script",
      "}}",
    ]),
    (words) => isNodeScriptCommand(words, "scripts/release/verify-target.mjs", "verify"),
    (words) => isNodeScriptCommand(words, "scripts/m8/lifecycle.mjs"),
    (words) => isNodeScriptCommand(words, "scripts/m8/check.mjs", "update-fixture"),
    (words) => isNodeScriptCommand(words, "scripts/m8/startup.mjs"),
    (words) => isNodeScriptCommand(words, "scripts/m8/paired-performance.mjs"),
    (words) => isNodeScriptCommand(words, "scripts/m8/long-run.mjs"),
    (words) => isNodeScriptCommand(words, "scripts/m8/trusted-evidence.mjs", "collect-target"),
    (words) => isNodeScriptCommand(words, "scripts/m8/trusted-evidence.mjs", "write-checksums"),
  ];
  const packageStageIndexes = commandIndexes(packageCommands, packageStagePredicates);
  const packageAttestations = attestationInputs(packageJob);
  const expectedPackageAttestations = [
    {
      "subject-checksums":
        "trusted/${{ matrix.runtime_target }}/subjects.sha256",
    },
    {
      "subject-path": "trusted/${{ matrix.runtime_target }}/target.json",
    },
  ];
  const packageTrustStepIndexes = [
    packageJob.steps.findIndex((step) =>
      stepHasExecutableCommand(step, packageStagePredicates[8])
    ),
    packageJob.steps.findIndex((step) =>
      stepHasExecutableCommand(step, packageStagePredicates[9])
    ),
    packageJob.steps.findIndex((step) =>
      step?.with?.["subject-checksums"] ===
        "trusted/${{ matrix.runtime_target }}/subjects.sha256"
    ),
    packageJob.steps.findIndex((step) =>
      step?.with?.["subject-path"] ===
        "trusted/${{ matrix.runtime_target }}/target.json"
    ),
    packageJob.steps.findIndex((step) =>
      typeof step?.uses === "string" && step.uses.startsWith("actions/upload-artifact@")
    ),
  ];
  if (
    packageCommands.filter(packageStagePredicates[0]).length !== 1 ||
    packageCommands.filter(packageStagePredicates[1]).length !== 1 ||
    packageStageIndexes.some((index) => index < 0) ||
    packageStageIndexes.some((index, position) =>
      position > 0 && index <= packageStageIndexes[position - 1]
    ) ||
    !orderedStepIndexes(packageTrustStepIndexes) ||
    canonicalJson(packageAttestations) !== canonicalJson(expectedPackageAttestations) ||
    !uses(packageJob, "actions/upload-artifact@")
  ) {
    fail(
      "M8 package matrix must build once, verify target bytes, create ordered reports, collect evidence, and attest it",
    );
  }
  const aggregateJob = value.jobs["aggregate-audit"];
  const publishJob = value.jobs.publish;
  const aggregateCommands = executableCommands(aggregateJob);
  const aggregateCreate = (words) =>
    isNodeScriptCommand(words, "scripts/m8/aggregate-audit.mjs", "create");
  const aggregateTrustStepIndexes = [
    aggregateJob.steps.findIndex((step) =>
      typeof step?.uses === "string" && step.uses.startsWith("actions/download-artifact@")
    ),
    aggregateJob.steps.findIndex((step) =>
      stepHasExecutableCommand(step, aggregateCreate)
    ),
    aggregateJob.steps.findIndex((step) =>
      step?.with?.["subject-checksums"] === "trusted/aggregate-subjects.sha256"
    ),
    aggregateJob.steps.findIndex((step) =>
      step?.with?.["subject-path"] === "trusted/aggregate.json"
    ),
  ];
  if (
    aggregateJob.environment !== "onepix-release-approval" ||
    publishJob.environment !== "onepix-release-approval" ||
    !exactMapping(aggregateJob.permissions, {
      attestations: "write",
      contents: "read",
      "id-token": "write",
    }) ||
    !exactMapping(publishJob.permissions, { contents: "write" }) ||
    !exactNeeds(aggregateJob, ["local-audit", "package-target", "real-media"]) ||
    typeof aggregateJob.if !== "string" ||
    !aggregateJob.if.includes("always()") ||
    !exactNeeds(publishJob, ["package-target", "aggregate-audit"]) ||
    typeof publishJob.if !== "string" ||
    !publishJob.if.includes("needs.aggregate-audit.result == 'success'") ||
    !uses(aggregateJob, "actions/download-artifact@") ||
    !orderedStepIndexes(aggregateTrustStepIndexes) ||
    canonicalJson(attestationInputs(aggregateJob)) !== canonicalJson([
      { "subject-checksums": "trusted/aggregate-subjects.sha256" },
      { "subject-path": "trusted/aggregate.json" },
    ]) ||
    !uses(publishJob, "actions/download-artifact@")
  ) {
    fail(
      "M8 aggregate and publication dependencies, permissions, attestation, downloads, or approval are invalid",
    );
  }
  noRebuild(aggregateJob, "aggregate audit");
  noRebuild(publishJob, "publication");
  const aggregateStageIndexes = commandIndexes(aggregateCommands, [
    (words) => isGhCommand(words, "attestation", "verify"),
    aggregateCreate,
  ]);
  if (
    aggregateStageIndexes.some((index) => index < 0)
  ) {
    fail("M8 aggregate attestation verification is missing");
  }
  const publishRuns = runSource(publishJob);
  const publishCommands = executableCommands(publishJob);
  const publicationIndexes = commandIndexes(publishCommands, [
    (words) => isNodeScriptCommand(
      words,
      "scripts/m8/trusted-evidence.mjs",
      "verify-publication",
    ),
    (words) => isGhCommand(words, "release", "create") &&
      words.includes("--draft") && words.includes("--verify-tag"),
    (words) => isGhCommand(words, "release", "upload"),
    (words) => isGhCommand(words, "release", "edit") &&
      words.includes("--draft=false"),
  ]);
  if (
    /(?:^|\s)(?:touch|cp|mv|dd|echo|printf|truncate|zip|tar)\b|>>?|\btee\b/imu.test(publishRuns) ||
    /\s--clobber(?:\s|$)/u.test(publishRuns) ||
    publicationIndexes.some((index) => index < 0) ||
    publicationIndexes.some((index, position) =>
      position > 0 && index <= publicationIndexes[position - 1]
    )
  ) {
    fail(
      "M8 publication must verify bytes before a non-overwriting draft release and cannot mutate or replace them",
    );
  }
  const realMedia = value.jobs["real-media"];
  if (
    typeof realMedia.if !== "string" ||
    !realMedia.if.includes("approve_paid_media_smoke") ||
    !exactNeeds(realMedia, ["local-audit"]) ||
    !exactMapping(realMedia.permissions, { contents: "read" }) ||
    realMedia.environment !== "onepix-release-approval"
  ) {
    fail("M8 paid real-media lane requires separate explicit approval");
  }
  assertPinnedActions(Object.values(value.jobs));
  return Object.freeze({ jobs: Object.freeze(jobIds), targets: m8TrustedTargets });
}

export async function writeM8AggregateAudit(path, record) {
  await writeCanonicalJsonAtomic(path, record, {
    prefix: ".onepix-m8-trusted-aggregate-",
  });
}

async function readCanonicalEvidenceFile(path, label) {
  if (typeof path !== "string" || path.length === 0 || path.includes("\0")) {
    fail(`M8 ${label} path is invalid`);
  }
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    fail(`M8 ${label} must be a regular file`);
  }
  const source = await readFile(path, "utf8");
  if (Buffer.byteLength(source) !== metadata.size) {
    fail(`M8 ${label} changed while it was read`);
  }
  let value;
  try {
    value = JSON.parse(source);
  } catch {
    fail(`M8 ${label} JSON is invalid`);
  }
  if (source !== `${canonicalJson(value)}\n`) {
    fail(`M8 ${label} is not canonical JSON`);
  }
  return value;
}

export async function createM8AggregateAuditFromRequest(value, options = {}) {
  exactKeys(value, [
    "attestation_checksum_path",
    "candidate_manifest_path",
    "created_at",
    "github",
    "local_gate_path",
    "output_path",
    "prior_evidence_path",
    "target_record_paths",
  ], "aggregate creation request");
  if (
    !Array.isArray(value.target_record_paths) ||
    value.target_record_paths.length !== m8TrustedTargets.length ||
    typeof value.attestation_checksum_path !== "string" ||
    value.attestation_checksum_path.length === 0 ||
    value.attestation_checksum_path.includes("\0") ||
    typeof value.output_path !== "string" ||
    value.output_path.length === 0 ||
    value.output_path.includes("\0")
  ) {
    fail("M8 aggregate creation request is incomplete");
  }
  const [candidateValue, localGate, priorEvidence, ...targetRecords] =
    await Promise.all([
      readCanonicalEvidenceFile(
        value.candidate_manifest_path,
        "release candidate manifest",
      ),
      readCanonicalEvidenceFile(value.local_gate_path, "local gate evidence"),
      readCanonicalEvidenceFile(
        value.prior_evidence_path,
        "prior migration evidence",
      ),
      ...value.target_record_paths.map((path) =>
        readCanonicalEvidenceFile(path, "trusted target record")
      ),
    ]);
  const candidate = releaseCandidateManifestV1Schema.parse(candidateValue);
  const record = createM8AggregateAudit({
    candidate_manifest: candidate,
    created_at: value.created_at,
    github: value.github,
    local_gate: localGate,
    prior_evidence: priorEvidence,
    target_records: targetRecords,
  });
  validateM8AggregateAudit(record, {
    candidate_manifest: candidate,
    local_gate: localGate,
    now: options.now,
    target_records: targetRecords,
  });
  await writeM8AggregateAudit(value.output_path, record);
  await writeM8AttestationChecksums(
    value.attestation_checksum_path,
    record.attestation_subjects,
  );
  return record;
}

async function runCli(args) {
  const values = args.filter((value) => value !== "--");
  if (values.length === 2 && values[0] === "create") {
    const request = JSON.parse(await readFile(values[1], "utf8"));
    const record = await createM8AggregateAuditFromRequest(request);
    process.stdout.write(
      `M8_AGGREGATE_AUDIT_PASS targets=${record.targets.length} trusted=${record.trusted_status}\n`,
    );
    return;
  }
  if (values.length === 1 && values[0] === "assert-dispatch") {
    const version = process.env.M8_VERSION;
    if (typeof version !== "string") fail("M8 workflow version input is missing");
    let tagSha;
    try {
      const result = await execFileAsync(
        "git",
        ["rev-parse", "--verify", `refs/tags/v${version}^{commit}`],
        { encoding: "utf8", maxBuffer: 1024 * 1024 },
      );
      tagSha = result.stdout.trim();
    } catch {
      fail(`M8 protected workflow requires tag v${version}`);
    }
    const result = assertM8DispatchPolicy({
      environment: process.env.M8_PROTECTED_ENVIRONMENT,
      inputs: {
        approve_paid_media_smoke: process.env.M8_APPROVE_PAID_MEDIA === "true",
        approve_signing_distribution: process.env.M8_APPROVE_SIGNING === "true",
        candidate_sha: process.env.M8_CANDIDATE_SHA,
        channel: process.env.M8_CHANNEL,
        version,
      },
      ref: process.env.GITHUB_REF,
      repository: process.env.GITHUB_REPOSITORY,
      sha: process.env.GITHUB_SHA,
      tag_sha: tagSha,
    });
    process.stdout.write(
      `M8_PROTECTED_DISPATCH_PASS candidate=${result.candidate_sha} version=${result.version} channel=${result.channel}\n`,
    );
    return;
  }
  if (values.length === 2 && values[0] === "verify-workflow") {
    const workflow = parseYaml(await readFile(values[1], "utf8"));
    assertM8WorkflowPolicy(workflow);
    process.stdout.write("M8_WORKFLOW_POLICY_PASS jobs=5 targets=3\n");
    return;
  }
  fail(
    "Usage: aggregate-audit.mjs assert-dispatch | create <request.json> | verify-workflow <workflow.yml>",
  );
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runCli(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}

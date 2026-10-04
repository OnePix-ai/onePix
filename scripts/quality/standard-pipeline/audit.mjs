import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import {
  MEDIA_RESOURCES_AUDIT_GATES,
  verifyGitHubAttestation as verifyMediaResourcesGitHubAttestation,
  verifyGitHubRunData as verifyMediaResourcesGitHubRunData,
} from "../media-resources/audit.mjs";
import { hasMatchingGitHubCertificate } from "../../github-attestation-policy.mjs";
import {
  resolvePnpmInvocation,
  runWithStandardPipelineNetworkAudit,
} from "./process.mjs";
import {
  assertStandardPipelineCompatibilityIdentity,
  readStandardPipelineCompatibilityIdentity,
} from "./compatibility.mjs";

const candidatePattern = /^[a-f0-9]{40}$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;
const timestampPattern =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const maxEvidenceAgeMs = 24 * 60 * 60 * 1_000;
const maxLaneDurationMs = 2 * 60 * 60 * 1_000;
const maxClockSkewMs = 5 * 60 * 1_000;
const workflowPath = ".github/workflows/desktop-build.yml";
const workflowIdentity = `OnePix-ai/onePix/${workflowPath}`;
const scriptPath = fileURLToPath(import.meta.url);
const defaultRepositoryRoot = resolve(dirname(scriptPath), "../../..");
const execFileAsync = promisify(execFile);
const maxEvidenceFileBytes = 32 * 1_024 * 1_024;
const trustedStatuses = Object.freeze([
  "PASS",
  "FAIL",
  "CANCELLED",
  "CAPACITY_BLOCKED",
]);
const canonicalCommandIds = Object.freeze([
  "compatibility-contracts",
  "standard-pipeline-tests",
  "standard-pipeline-coverage",
  "real-media",
  "quick-create-e2e",
]);

function isSourceRefForEvent(eventName, sourceRef) {
  if (typeof sourceRef !== "string") return false;
  if (eventName === "pull_request") {
    return /^refs\/pull\/[1-9][0-9]*\/merge$/u.test(sourceRef);
  }
  return ["push", "workflow_dispatch"].includes(eventName) &&
    /^refs\/(?:heads|tags)\/.+/u.test(sourceRef);
}

const laneDefinitions = Object.freeze({
  "standard-pipeline-contract": Object.freeze({
    checks: Object.freeze([
      "Check",
      "Deterministic core",
      "Deterministic core coverage",
      "Media resources",
      "Media resources visual",
      "Standard pipeline",
      "Standard pipeline coverage",
      "Standard pipeline canonical",
    ]),
    job: "standard-pipeline-contract",
    jobName: "Standard pipeline contract",
  }),
  "standard-pipeline-repeat": Object.freeze({
    checks: Object.freeze(["Standard pipeline repeat"]),
    job: "standard-pipeline-repeat",
    jobName: "Standard pipeline repeat",
  }),
  "standard-pipeline-quick-create-darwin-x64": Object.freeze({
    checks: Object.freeze(["Standard pipeline Quick Create"]),
    job: "standard-pipeline-quick-create",
    jobName: "Standard pipeline Quick Create (macOS x64)",
  }),
  "standard-pipeline-quick-create-darwin-arm64": Object.freeze({
    checks: Object.freeze(["Standard pipeline Quick Create"]),
    job: "standard-pipeline-quick-create",
    jobName: "Standard pipeline Quick Create (macOS arm64)",
  }),
  "standard-pipeline-quick-create-win32-x64": Object.freeze({
    checks: Object.freeze(["Standard pipeline Quick Create"]),
    job: "standard-pipeline-quick-create",
    jobName: "Standard pipeline Quick Create (Windows x64)",
  }),
  "standard-pipeline-package-smoke-darwin-x64": Object.freeze({
    checks: Object.freeze(["Package", "Standard pipeline package smoke"]),
    job: "standard-pipeline-package-smoke",
    jobName: "Standard pipeline package smoke (macOS x64)",
  }),
  "standard-pipeline-package-smoke-darwin-arm64": Object.freeze({
    checks: Object.freeze(["Package", "Standard pipeline package smoke"]),
    job: "standard-pipeline-package-smoke",
    jobName: "Standard pipeline package smoke (macOS arm64)",
  }),
  "standard-pipeline-package-smoke-win32-x64": Object.freeze({
    checks: Object.freeze(["Package", "Standard pipeline package smoke"]),
    job: "standard-pipeline-package-smoke",
    jobName: "Standard pipeline package smoke (Windows x64)",
  }),
});

export const STANDARD_PIPELINE_TRUSTED_LANES = Object.freeze([
  "standard-pipeline-contract",
  "standard-pipeline-repeat",
  "standard-pipeline-quick-create-darwin-x64",
  "standard-pipeline-quick-create-darwin-arm64",
  "standard-pipeline-quick-create-win32-x64",
  "standard-pipeline-package-smoke-darwin-x64",
  "standard-pipeline-package-smoke-darwin-arm64",
  "standard-pipeline-package-smoke-win32-x64",
]);

function recordEvidencePaths(lane, candidate) {
  const prefix = `test-results/standard-pipeline/${candidate}`;
  if (lane === "standard-pipeline-contract") {
    return [`${prefix}/local/canonical.json`];
  }
  if (lane === "standard-pipeline-repeat") {
    return [`${prefix}/local/repeat-summary.json`];
  }
  return [`${prefix}/ci/${lane}.json`];
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function hasExactKeys(value, expectedKeys) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const actual = Object.keys(value).sort();
  const expected = [...expectedKeys].sort();
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function sameValues(actual, expected) {
  return Array.isArray(actual) &&
    actual.length === expected.length &&
    actual.every((value, index) => value === expected[index]);
}

function isTrustedProvenance(value, definition) {
  return hasExactKeys(value, [
    "eventName",
    "job",
    "jobName",
    "kind",
    "repository",
    "runAttempt",
    "runId",
    "runnerEnvironment",
    "sourceRef",
    "sourceSha",
    "workflowRef",
    "workflowSha",
  ]) &&
    value.kind === "github-actions-oidc" &&
    value.repository === "OnePix-ai/onePix" &&
    value.job === definition.job &&
    value.jobName === definition.jobName &&
    ["pull_request", "push", "workflow_dispatch"].includes(value.eventName) &&
    isSourceRefForEvent(value.eventName, value.sourceRef) &&
    typeof value.sourceSha === "string" &&
    candidatePattern.test(value.sourceSha) &&
    typeof value.runAttempt === "string" &&
    /^[1-9][0-9]*$/u.test(value.runAttempt) &&
    typeof value.runId === "string" &&
    /^[1-9][0-9]*$/u.test(value.runId) &&
    value.runnerEnvironment === "github-hosted" &&
    typeof value.workflowRef === "string" &&
    value.workflowRef.startsWith(`${workflowIdentity}@refs/`) &&
    typeof value.workflowSha === "string" &&
    candidatePattern.test(value.workflowSha);
}

function isEvidenceEntry(value) {
  return hasExactKeys(value, ["path", "sha256"]) &&
    typeof value.path === "string" &&
    value.path.startsWith("test-results/") &&
    !value.path.includes("\\") &&
    !value.path.split("/").includes("..") &&
    typeof value.sha256 === "string" &&
    sha256Pattern.test(value.sha256);
}

function hasExactRecordEvidence(payload) {
  if (
    payload === null ||
    typeof payload !== "object" ||
    laneDefinitions[payload.lane] === undefined ||
    typeof payload.candidate !== "string" ||
    !candidatePattern.test(payload.candidate) ||
    !Array.isArray(payload.evidence)
  ) {
    return false;
  }
  if (
    payload.status !== "PASS" &&
    trustedStatuses.includes(payload.status) &&
    payload.evidence.length === 0
  ) {
    return true;
  }
  const expectedPaths = recordEvidencePaths(
    payload.lane,
    payload.candidate,
  );
  const actualPaths = payload.evidence.map((entry) => entry?.path);
  return payload.evidence.every(isEvidenceEntry) &&
    actualPaths.length === expectedPaths.length &&
    new Set(actualPaths).size === actualPaths.length &&
    sameValues(actualPaths, expectedPaths);
}

function isRepeatSummary(value, candidate) {
  if (
    !hasExactKeys(value, ["attempts", "candidate", "status"]) ||
    value.candidate !== candidate ||
    value.status !== "PASS" ||
    !Array.isArray(value.attempts) ||
    value.attempts.length !== 20
  ) {
    return false;
  }
  const runIds = new Set();
  return value.attempts.every((attempt, index) => {
    if (
      !hasExactKeys(attempt, [
        "attempt",
        "candidate",
        "runId",
        "status",
      ]) ||
      attempt.attempt !== index + 1 ||
      attempt.candidate !== candidate ||
      attempt.status !== "PASS" ||
      typeof attempt.runId !== "string" ||
      !/^[A-Za-z0-9._-]{8,128}$/u.test(attempt.runId) ||
      runIds.has(attempt.runId)
    ) {
      return false;
    }
    runIds.add(attempt.runId);
    return true;
  });
}

function validateRecordShape(record) {
  if (
    !hasExactKeys(record, ["payload", "payloadSha256"]) ||
    typeof record.payloadSha256 !== "string" ||
    !sha256Pattern.test(record.payloadSha256) ||
    !hasExactKeys(record.payload, [
      "candidate",
      "checks",
      "completedAt",
      "evidence",
      "lane",
      "provenance",
      "repeat",
      "schemaVersion",
      "startedAt",
      "status",
    ])
  ) {
    return false;
  }
  const payload = record.payload;
  const definition = laneDefinitions[payload.lane];
  return definition !== undefined &&
    payload.schemaVersion === 1 &&
    typeof payload.candidate === "string" &&
    candidatePattern.test(payload.candidate) &&
    sameValues(payload.checks, definition.checks) &&
    typeof payload.completedAt === "string" &&
    timestampPattern.test(payload.completedAt) &&
    hasExactRecordEvidence(payload) &&
    typeof payload.startedAt === "string" &&
    timestampPattern.test(payload.startedAt) &&
    trustedStatuses.includes(payload.status) &&
    isTrustedProvenance(payload.provenance, definition) &&
    (
      payload.lane === "standard-pipeline-repeat"
        ? (
          payload.status === "PASS"
            ? isRepeatSummary(payload.repeat, payload.candidate)
            : payload.repeat === null ||
              isRepeatSummary(payload.repeat, payload.candidate)
        )
        : payload.repeat === null
    );
}

function recordTimeBlocker(record, now) {
  const started = Date.parse(record.payload.startedAt);
  const completed = Date.parse(record.payload.completedAt);
  const nowMs = now.getTime();
  if (
    !Number.isFinite(started) ||
    !Number.isFinite(completed) ||
    !Number.isFinite(nowMs) ||
    completed < started ||
    completed - started > maxLaneDurationMs ||
    completed > nowMs + maxClockSkewMs
  ) {
    return "STANDARD_PIPELINE_TRUSTED_EVIDENCE_STALE";
  }
  if (nowMs - completed > maxEvidenceAgeMs) {
    return "STANDARD_PIPELINE_TRUSTED_EVIDENCE_EXPIRED";
  }
  return undefined;
}

function inferredCandidate(options) {
  if (
    typeof options.candidate === "string" &&
    candidatePattern.test(options.candidate)
  ) {
    return options.candidate;
  }
  for (const value of options.standardPipelineTrusted ?? []) {
    const candidate = value?.record?.payload?.candidate;
    if (typeof candidate === "string" && candidatePattern.test(candidate)) {
      return candidate;
    }
  }
  return "NOT_AVAILABLE";
}

export function createTrustedLaneRecord(options) {
  const definition = laneDefinitions[options?.lane];
  if (definition === undefined) {
    throw new TypeError("Standard pipeline trusted evidence lane is invalid");
  }
  const payload = {
    candidate: options.candidate,
    checks: definition.checks,
    completedAt: options.completedAt,
    evidence: options.evidence ?? [],
    lane: options.lane,
    provenance: options.provenance,
    repeat: options.lane === "standard-pipeline-repeat" ? options.repeat : null,
    schemaVersion: 1,
    startedAt: options.startedAt,
    status: options.status,
  };
  const record = {
    payload,
    payloadSha256: sha256(JSON.stringify(payload)),
  };
  if (!validateRecordShape(record)) {
    throw new TypeError("Standard pipeline trusted evidence record is invalid");
  }
  return record;
}

async function writeJsonAtomic(path, value) {
  const temporaryPath = join(
    dirname(path),
    `.${basename(path)}.${randomUUID()}.tmp`,
  );
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await rename(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

async function readRegularFile(path, maximumBytes = maxEvidenceFileBytes) {
  const [metadata, resolvedPath] = await Promise.all([
    lstat(path),
    realpath(path),
  ]);
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    metadata.size <= 0 ||
    metadata.size > maximumBytes ||
    resolvedPath !== path
  ) {
    throw new Error(`Standard pipeline evidence file is invalid: ${path}`);
  }
  return readFile(path);
}

async function collectFiles(root, options = {}) {
  const maximumFiles = options.maximumFiles ?? 8_192;
  const rootPath = await realpath(root);
  const files = [];
  const visit = async (directory) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (files.length >= maximumFiles) {
        throw new Error("Standard pipeline evidence contains too many files");
      }
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error("Standard pipeline evidence cannot contain symbolic links");
      }
      if (entry.isDirectory()) {
        await visit(path);
      } else if (entry.isFile()) {
        files.push({
          path,
          relativePath: relative(rootPath, path).replaceAll("\\", "/"),
        });
      } else {
        throw new Error("Standard pipeline evidence contains an unsupported file type");
      }
    }
  };
  await visit(rootPath);
  return { files, rootPath };
}

function pathSuffixes(path) {
  const normalized = path.replaceAll("\\", "/");
  const suffixes = [normalized];
  for (const marker of ["test-results/", "test-results/standard-pipeline/"]) {
    const markerIndex = normalized.indexOf(marker);
    if (markerIndex !== -1) {
      suffixes.push(normalized.slice(markerIndex + marker.length));
    }
  }
  return [...new Set(suffixes)];
}

function matchingFiles(files, expectedPath) {
  const suffixes = pathSuffixes(expectedPath);
  return files.filter(({ relativePath }) =>
    suffixes.some((suffix) =>
      relativePath === suffix || relativePath.endsWith(`/${suffix}`)
    )
  );
}

function uniqueFile(files, expectedPath) {
  const matches = matchingFiles(files, expectedPath);
  if (matches.length !== 1) {
    throw new Error(`Expected one Standard pipeline evidence file for ${expectedPath}`);
  }
  return matches[0].path;
}

function validTimestamp(value) {
  return typeof value === "string" &&
    timestampPattern.test(value) &&
    Number.isFinite(Date.parse(value));
}

function localRecordKeys(hasRepeatAttempt) {
  return [
    "architecture",
    "candidate",
    "commands",
    "completedAt",
    "dirtyDevelopmentOverride",
    "evidence",
    "compatibility",
    "lane",
    "nodeVersion",
    "packaged",
    "platform",
    "pnpmVersion",
    ...(hasRepeatAttempt ? ["repeatAttempt"] : []),
    "runId",
    "schemaVersion",
    "startedAt",
    "status",
    "trusted",
  ];
}

async function validateLocalCanonicalRecord({
  bytes,
  candidate,
  compatibility,
  expectedAttempt,
  files,
}) {
  const record = JSON.parse(bytes.toString("utf8"));
  if (
    !hasExactKeys(record, localRecordKeys(expectedAttempt !== undefined)) ||
    record.schemaVersion !== 2 ||
    record.candidate !== candidate ||
    record.lane !== "local" ||
    record.trusted !== false ||
    record.packaged !== false ||
    record.dirtyDevelopmentOverride !== false ||
    record.status !== "PASS" ||
    (expectedAttempt !== undefined && record.repeatAttempt !== expectedAttempt) ||
    typeof record.runId !== "string" ||
    !/^[A-Za-z0-9._-]{8,128}$/u.test(record.runId) ||
    typeof record.architecture !== "string" ||
    typeof record.platform !== "string" ||
    typeof record.nodeVersion !== "string" ||
    typeof record.pnpmVersion !== "string" ||
    !validTimestamp(record.startedAt) ||
    !validTimestamp(record.completedAt) ||
    Date.parse(record.completedAt) < Date.parse(record.startedAt) ||
    Date.parse(record.completedAt) - Date.parse(record.startedAt) >
      maxLaneDurationMs ||
    !hasExactKeys(record.compatibility, [
      "manifestSha256",
      "scenarioCount",
      "schemaVersion",
    ]) ||
    !Array.isArray(record.commands) ||
    !Array.isArray(record.evidence) ||
    record.commands.length !== canonicalCommandIds.length ||
    record.evidence.length !== canonicalCommandIds.length
  ) {
    throw new Error("Standard pipeline local canonical record is invalid");
  }
  assertStandardPipelineCompatibilityIdentity(record.compatibility, compatibility);

  const evidenceHashes = [];
  for (const [index, id] of canonicalCommandIds.entries()) {
    const nodeCommand = true;
    const command = record.commands[index];
    if (
      !hasExactKeys(command, [
        "completedAt",
        "exitCode",
        "id",
        ...(nodeCommand
          ? ["externalIoAttempts", "networkDenialReadyProcesses"]
          : []),
        "outputSha256",
        "startedAt",
      ]) ||
      command.id !== id ||
      command.exitCode !== 0 ||
      !sha256Pattern.test(command.outputSha256) ||
      !validTimestamp(command.startedAt) ||
      !validTimestamp(command.completedAt) ||
      Date.parse(command.completedAt) < Date.parse(command.startedAt) ||
      (nodeCommand &&
        (
          command.externalIoAttempts !== 0 ||
          !Number.isSafeInteger(command.networkDenialReadyProcesses) ||
          command.networkDenialReadyProcesses < 1
        ))
    ) {
      throw new Error(`Standard pipeline local command ${index + 1} is invalid`);
    }
    const evidence = record.evidence[index];
    const expectedPath = [
      "test-results",
      "standard-pipeline",
      candidate,
      "local",
      "runs",
      record.runId,
      `command-${String(index + 1).padStart(2, "0")}.log`,
    ].join("/");
    if (
      !isEvidenceEntry(evidence) ||
      evidence.path !== expectedPath ||
      evidence.sha256 !== command.outputSha256
    ) {
      throw new Error(`Standard pipeline local evidence ${index + 1} is invalid`);
    }
    const evidenceBytes = await readRegularFile(uniqueFile(files, expectedPath));
    const actualHash = sha256(evidenceBytes);
    if (actualHash !== evidence.sha256) {
      throw new Error(`Standard pipeline local evidence ${index + 1} hash is invalid`);
    }
    evidenceHashes.push(actualHash);
  }
  return {
    completedAt: record.completedAt,
    evidenceHashes,
    evidenceSha256: sha256(bytes),
    runId: record.runId,
  };
}

function parseRepeatSummary(value, candidate, compatibility) {
  if (
    !hasExactKeys(value, [
      "attempts",
      "candidate",
      "completedAt",
      "compatibility",
      "lane",
      "packaged",
      "schemaVersion",
      "startedAt",
      "status",
      "trusted",
    ]) ||
    value.schemaVersion !== 2 ||
    value.candidate !== candidate ||
    value.lane !== "local" ||
    value.packaged !== false ||
    value.trusted !== false ||
    value.status !== "PASS" ||
    !validTimestamp(value.startedAt) ||
    !validTimestamp(value.completedAt) ||
    Date.parse(value.completedAt) < Date.parse(value.startedAt) ||
    !Array.isArray(value.attempts) ||
    value.attempts.length !== 20
  ) {
    throw new Error("Standard pipeline local repeat summary is invalid");
  }
  assertStandardPipelineCompatibilityIdentity(value.compatibility, compatibility);
  return value;
}

async function validateLocalRepeatEvidence({
  bytes,
  candidate,
  compatibility,
  files,
}) {
  const summary = parseRepeatSummary(
    JSON.parse(bytes.toString("utf8")),
    candidate,
    compatibility,
  );
  const localPrefix = `test-results/standard-pipeline/${candidate}/local`;
  const runIds = new Set();
  for (let index = 0; index < 20; index += 1) {
    const attemptNumber = index + 1;
    const summaryAttempt = summary.attempts[index];
    if (
      !hasExactKeys(summaryAttempt, [
        "attempt",
        "candidate",
        "evidenceHashes",
        "evidenceSha256",
        "runId",
        "status",
      ]) ||
      summaryAttempt.attempt !== attemptNumber ||
      summaryAttempt.candidate !== candidate ||
      summaryAttempt.status !== "PASS" ||
      !Array.isArray(summaryAttempt.evidenceHashes) ||
      summaryAttempt.evidenceHashes.length !== canonicalCommandIds.length ||
      summaryAttempt.evidenceHashes.some((value) =>
        typeof value !== "string" || !sha256Pattern.test(value)
      ) ||
      typeof summaryAttempt.evidenceSha256 !== "string" ||
      !sha256Pattern.test(summaryAttempt.evidenceSha256) ||
      typeof summaryAttempt.runId !== "string" ||
      !/^[A-Za-z0-9._-]{8,128}$/u.test(summaryAttempt.runId) ||
      runIds.has(summaryAttempt.runId)
    ) {
      throw new Error("Standard pipeline local repeat attempt summary is invalid");
    }
    runIds.add(summaryAttempt.runId);
    const attemptPath = uniqueFile(
      files,
      `${localPrefix}/attempt-${String(attemptNumber).padStart(2, "0")}.json`,
    );
    const attemptBytes = await readRegularFile(attemptPath);
    const attempt = await validateLocalCanonicalRecord({
      bytes: attemptBytes,
      candidate,
      compatibility,
      expectedAttempt: attemptNumber,
      files,
    });
    if (
      attempt.runId !== summaryAttempt.runId ||
      attempt.evidenceSha256 !== summaryAttempt.evidenceSha256 ||
      JSON.stringify(attempt.evidenceHashes) !==
        JSON.stringify(summaryAttempt.evidenceHashes)
    ) {
      throw new Error("Standard pipeline local repeat attempt binding is invalid");
    }
  }
  return summary;
}

export async function validateLocalStandardPipelineEvidence(options) {
  try {
    const candidate = options.candidate;
    const repositoryRoot = options.repositoryRoot ?? defaultRepositoryRoot;
    const compatibility = await (
      options.compatibilityIdentity?.(repositoryRoot) ??
        readStandardPipelineCompatibilityIdentity(repositoryRoot)
    );
    assertStandardPipelineCompatibilityIdentity(compatibility);
    const { files } = options.files === undefined
      ? await collectFiles(options.evidenceRoot)
      : { files: options.files };
    const localPrefix = `test-results/standard-pipeline/${candidate}/local`;
    const canonicalPath = uniqueFile(files, `${localPrefix}/canonical.json`);
    const summaryPath = uniqueFile(files, `${localPrefix}/repeat-summary.json`);
    const canonicalBytes = await readRegularFile(canonicalPath);
    const canonical = await validateLocalCanonicalRecord({
      bytes: canonicalBytes,
      candidate,
      compatibility,
      files,
    });
    const summaryBytes = await readRegularFile(summaryPath);
    const summary = await validateLocalRepeatEvidence({
      bytes: summaryBytes,
      candidate,
      compatibility,
      files,
    });
    const latest = Math.max(
      Date.parse(canonical.completedAt),
      Date.parse(summary.completedAt),
    );
    const now = options.now instanceof Date ? options.now : new Date();
    if (
      latest > now.getTime() + maxClockSkewMs ||
      now.getTime() - latest > maxEvidenceAgeMs
    ) {
      return "invalid";
    }
    return "pass";
  } catch (error) {
    if (
      error instanceof Error &&
      (
        error.message.startsWith("Expected one Standard pipeline evidence file for") ||
        error.code === "ENOENT"
      )
    ) {
      return "missing";
    }
    return "invalid";
  }
}

export function audit(options = {}) {
  const blockers = new Set();
  const candidate = inferredCandidate(options);
  const now = options.now instanceof Date ? options.now : new Date();
  const local = options.local ?? "pass";
  const mediaResourcesTrusted = options.mediaResourcesTrusted ?? "missing";
  if (local !== "pass") {
    blockers.add(
      local === "missing"
        ? "STANDARD_PIPELINE_LOCAL_EVIDENCE_MISSING"
        : "STANDARD_PIPELINE_LOCAL_EVIDENCE_INVALID",
    );
  }
  if (mediaResourcesTrusted !== "pass") {
    blockers.add(
      mediaResourcesTrusted === "missing"
        ? "MEDIA_RESOURCES_TRUSTED_EVIDENCE_MISSING"
        : "MEDIA_RESOURCES_TRUSTED_EVIDENCE_INVALID",
    );
  }

  const seen = new Set();
  for (const value of options.standardPipelineTrusted ?? []) {
    const record = value?.record;
    const lane = record?.payload?.lane;
    if (typeof lane === "string") {
      if (seen.has(lane)) blockers.add("STANDARD_PIPELINE_TRUSTED_LANE_DUPLICATE");
      seen.add(lane);
    }
    if (!hasExactRecordEvidence(record?.payload)) {
      blockers.add("STANDARD_PIPELINE_TRUSTED_EVIDENCE_INVALID");
    }
    if (!validateRecordShape(record)) {
      if (lane === "standard-pipeline-repeat") blockers.add("STANDARD_PIPELINE_REPEAT_SUMMARY_INVALID");
      blockers.add("STANDARD_PIPELINE_TRUSTED_PROVENANCE_INVALID");
      continue;
    }
    if (record.payloadSha256 !== sha256(JSON.stringify(record.payload))) {
      blockers.add("STANDARD_PIPELINE_TRUSTED_HASH_INVALID");
    }
    if (record.payload.candidate !== candidate) {
      blockers.add("STANDARD_PIPELINE_TRUSTED_CANDIDATE_MISMATCH");
    }
    if (record.payload.status !== "PASS") {
      blockers.add("STANDARD_PIPELINE_TRUSTED_LANE_FAILED");
    }
    const timeBlocker = recordTimeBlocker(record, now);
    if (timeBlocker !== undefined) blockers.add(timeBlocker);
    if (value.evidenceVerified !== true) {
      blockers.add(
        value.evidenceBlocker === "STANDARD_PIPELINE_TRUSTED_HASH_INVALID"
          ? "STANDARD_PIPELINE_TRUSTED_HASH_INVALID"
          : "STANDARD_PIPELINE_TRUSTED_EVIDENCE_INVALID",
      );
    }
    if (
      value.attestationVerified !== true ||
      value.runVerified !== true
    ) {
      blockers.add("STANDARD_PIPELINE_TRUSTED_PROVENANCE_INVALID");
    }
  }
  if (
    STANDARD_PIPELINE_TRUSTED_LANES.some((lane) => !seen.has(lane)) ||
    seen.size !== STANDARD_PIPELINE_TRUSTED_LANES.length
  ) {
    blockers.add("STANDARD_PIPELINE_TRUSTED_EVIDENCE_MISSING");
  }

  const blockerList = [...blockers];
  const trusted = blockerList.some((blocker) =>
    blocker.startsWith("MEDIA_RESOURCES_TRUSTED_") ||
    blocker.startsWith("STANDARD_PIPELINE_TRUSTED_") ||
    blocker === "STANDARD_PIPELINE_REPEAT_SUMMARY_INVALID"
  )
    ? "blocked"
    : "pass";
  return {
    candidate,
    complete: local === "pass" && trusted === "pass",
    local,
    trusted,
    blockers: blockerList,
  };
}

export function verifyGitHubRunData({ jobs, record, run }) {
  if (!validateRecordShape(record) || !Array.isArray(jobs?.jobs)) {
    return false;
  }
  const { payload } = record;
  const { provenance } = payload;
  if (
    run?.event !== provenance.eventName ||
    run?.head_repository?.full_name !== "OnePix-ai/onePix" ||
    run?.head_sha !== payload.candidate ||
    run?.id !== Number(provenance.runId) ||
    run?.path !== workflowPath ||
    run?.run_attempt !== Number(provenance.runAttempt) ||
    !isAcceptedGitHubRunState(run)
  ) {
    return false;
  }
  const job = jobs.jobs.find((value) =>
    value?.name === provenance.jobName &&
    value?.status === "completed" &&
    value?.conclusion === "success"
  );
  if (job === undefined) return false;
  const jobStarted = Date.parse(job.started_at);
  const jobCompleted = Date.parse(job.completed_at);
  const evidenceStarted = Date.parse(payload.startedAt);
  const evidenceCompleted = Date.parse(payload.completedAt);
  return Number.isFinite(jobStarted) &&
    Number.isFinite(jobCompleted) &&
    evidenceStarted >= jobStarted - maxClockSkewMs &&
    evidenceCompleted <= jobCompleted + maxClockSkewMs &&
    payload.checks.every((name) =>
      job.steps?.some((step) =>
        step?.name === name &&
        step?.status === "completed" &&
        step?.conclusion === "success"
      )
    );
}

function isAcceptedGitHubRunState(run) {
  return (
    run?.status === "in_progress" &&
    run?.conclusion === null
  ) || (
    run?.status === "completed" &&
    run?.conclusion === "success"
  );
}

function createGitHubRunVerifier() {
  const cache = new Map();
  return async ({ record, verify = verifyGitHubRunData }) => {
    const runId = record.payload?.provenance?.runId ??
      record.provenance?.runId;
    if (typeof runId !== "string" || !/^[1-9][0-9]*$/u.test(runId)) {
      return false;
    }
    if (!cache.has(runId)) {
      cache.set(runId, Promise.all([
        execFileAsync("gh", [
          "api",
          `repos/OnePix-ai/onePix/actions/runs/${runId}`,
        ], { encoding: "utf8", maxBuffer: 8 * 1_024 * 1_024 }),
        execFileAsync("gh", [
          "api",
          `repos/OnePix-ai/onePix/actions/runs/${runId}/jobs?filter=latest&per_page=100`,
        ], { encoding: "utf8", maxBuffer: 8 * 1_024 * 1_024 }),
      ]));
    }
    try {
      const [runResult, jobsResult] = await cache.get(runId);
      return verify({
        jobs: JSON.parse(jobsResult.stdout),
        record,
        run: JSON.parse(runResult.stdout),
      });
    } catch {
      return false;
    }
  };
}

export async function verifyGitHubAttestation(path, record, options = {}) {
  try {
    if (!validateRecordShape(record)) return false;
    const { payload } = record;
    const execute = options.execute ?? execFileAsync;
    const result = await execute("gh", [
      "attestation",
      "verify",
      path,
      "--repo",
      "OnePix-ai/onePix",
      "--signer-workflow",
      workflowIdentity,
      "--signer-digest",
      payload.provenance.workflowSha,
      "--source-digest",
      payload.provenance.sourceSha,
      "--source-ref",
      payload.provenance.sourceRef,
      "--cert-oidc-issuer",
      "https://token.actions.githubusercontent.com",
      "--deny-self-hosted-runners",
      "--format",
      "json",
    ], { encoding: "utf8", maxBuffer: 16 * 1_024 * 1_024 });
    const parsed = JSON.parse(result.stdout);
    return hasMatchingGitHubCertificate(parsed, payload.provenance);
  } catch {
    return false;
  }
}

function validateCiLaneSummary(value, lane, candidate) {
  const expectedCommandIds = lane.startsWith("standard-pipeline-quick-create-")
    ? ["quick-create-e2e"]
    : lane.startsWith("standard-pipeline-package-smoke-")
      ? ["verify-package", "package-smoke"]
      : undefined;
  if (
    expectedCommandIds === undefined ||
    !hasExactKeys(value, [
      "candidate",
      "commands",
      "completedAt",
      "externalIoAttempts",
      "lane",
      "networkDenialReadyProcesses",
      "schemaVersion",
      "startedAt",
      "status",
    ]) ||
    value.schemaVersion !== 1 ||
    value.candidate !== candidate ||
    value.lane !== lane ||
    value.status !== "PASS" ||
    value.externalIoAttempts !== 0 ||
    !Number.isSafeInteger(value.networkDenialReadyProcesses) ||
    value.networkDenialReadyProcesses < 1 ||
    !validTimestamp(value.startedAt) ||
    !validTimestamp(value.completedAt) ||
    Date.parse(value.completedAt) < Date.parse(value.startedAt) ||
    Date.parse(value.completedAt) - Date.parse(value.startedAt) >
      maxLaneDurationMs ||
    !Array.isArray(value.commands) ||
    value.commands.length !== expectedCommandIds.length
  ) {
    throw new Error("Standard pipeline CI lane summary is invalid");
  }
  for (const [index, command] of value.commands.entries()) {
    if (
      !hasExactKeys(command, [
        "completedAt",
        "exitCode",
        "id",
        "startedAt",
      ]) ||
      command.id !== expectedCommandIds[index] ||
      command.exitCode !== 0 ||
      !validTimestamp(command.startedAt) ||
      !validTimestamp(command.completedAt) ||
      Date.parse(command.completedAt) < Date.parse(command.startedAt) ||
      Date.parse(command.startedAt) < Date.parse(value.startedAt) ||
      Date.parse(command.completedAt) > Date.parse(value.completedAt)
    ) {
      throw new Error(`Standard pipeline CI lane command ${index + 1} is invalid`);
    }
  }
}

async function verifyReferencedEvidence(record, files, compatibility) {
  try {
    if (
      !validateRecordShape(record) ||
      !hasExactRecordEvidence(record.payload)
    ) {
      return {
        blocker: "STANDARD_PIPELINE_TRUSTED_EVIDENCE_INVALID",
        verified: false,
      };
    }
    for (const evidence of record.payload.evidence) {
      const path = uniqueFile(files, evidence.path);
      const bytes = await readRegularFile(path);
      if (sha256(bytes) !== evidence.sha256) {
        return {
          blocker: "STANDARD_PIPELINE_TRUSTED_HASH_INVALID",
          verified: false,
        };
      }
      if (record.payload.lane === "standard-pipeline-contract") {
        await validateLocalCanonicalRecord({
          bytes,
          candidate: record.payload.candidate,
          compatibility,
          files,
        });
      } else if (record.payload.lane === "standard-pipeline-repeat") {
        const summary = await validateLocalRepeatEvidence({
          bytes,
          candidate: record.payload.candidate,
          compatibility,
          files,
        });
        if (
          JSON.stringify(record.payload.repeat) !==
            JSON.stringify(projectRepeatSummaryValue(summary))
        ) {
          throw new Error("Standard pipeline trusted repeat projection differs from its evidence");
        }
      } else {
        validateCiLaneSummary(
          JSON.parse(bytes.toString("utf8")),
          record.payload.lane,
          record.payload.candidate,
        );
      }
    }
    return { blocker: undefined, verified: true };
  } catch {
    return {
      blocker: "STANDARD_PIPELINE_TRUSTED_EVIDENCE_INVALID",
      verified: false,
    };
  }
}

export async function loadTrustedStandardPipelineEvidence(options) {
  const repositoryRoot = options.repositoryRoot ?? defaultRepositoryRoot;
  const compatibilityIdentity = options.compatibilityIdentity ??
    readStandardPipelineCompatibilityIdentity;
  const compatibility = await compatibilityIdentity(repositoryRoot);
  assertStandardPipelineCompatibilityIdentity(compatibility);
  const { files } = options.files === undefined
    ? await collectFiles(options.evidenceRoot)
    : { files: options.files };
  const verifyRun = options.verifyRun ?? createGitHubRunVerifier();
  const verifyAttestation =
    options.verifyAttestation ?? verifyGitHubAttestation;
  const recordFiles = files.filter(({ path }) =>
    /^standard-pipeline-trusted-.+\.json$/u.test(basename(path))
  );
  const results = [];
  for (const recordFile of recordFiles) {
    try {
      const bytes = await readRegularFile(recordFile.path, 1_024 * 1_024);
      const record = JSON.parse(bytes.toString("utf8"));
      const [attestationVerified, evidenceResult, runVerified] =
        await Promise.all([
          verifyAttestation(recordFile.path, record),
          verifyReferencedEvidence(record, files, compatibility),
          verifyRun({ record }),
        ]);
      results.push({
        attestationVerified,
        evidenceBlocker: evidenceResult.blocker,
        evidenceVerified: evidenceResult.verified,
        record,
        runVerified,
      });
    } catch {
      results.push({
        attestationVerified: false,
        evidenceBlocker: "STANDARD_PIPELINE_TRUSTED_EVIDENCE_INVALID",
        evidenceVerified: false,
        record: undefined,
        runVerified: false,
      });
    }
  }
  return results;
}

function isMediaResourcesProvenance(value, gate) {
  const workflowPaths = gate.id === "visual-windows"
    ? [
      ".github/workflows/desktop-build.yml",
      ".github/workflows/media-resources-visual-windows.yml",
    ]
    : [".github/workflows/desktop-build.yml"];
  const workflowPath = workflowPaths.find((path) =>
    value?.workflowRef?.startsWith(`OnePix-ai/onePix/${path}@refs/`)
  );
  const expectedJob = gate.id === "visual-windows"
    ? workflowPath === ".github/workflows/media-resources-visual-windows.yml"
      ? "visual"
      : "media-resources-visual-windows"
    : "package";
  const expectedJobName = gate.id === "visual-windows"
    ? "Windows visual comparison"
    : gate.id === "package-darwin-arm64"
      ? "macOS arm64"
      : gate.id === "package-win32-x64"
        ? "Windows x64"
        : "macOS x64";
  return hasExactKeys(value, [
    "eventName",
    "job",
    "jobName",
    "kind",
    "repository",
    "runAttempt",
    "runId",
    "runnerEnvironment",
    "sourceRef",
    "sourceSha",
    "workflowRef",
    "workflowSha",
  ]) &&
    value.kind === "github-actions-oidc" &&
    ["pull_request", "push", "workflow_dispatch"].includes(value.eventName) &&
    value.repository === "OnePix-ai/onePix" &&
    workflowPath !== undefined &&
    value.job === expectedJob &&
    typeof value.jobName === "string" &&
    value.jobName === expectedJobName &&
    typeof value.runAttempt === "string" &&
    /^[1-9][0-9]*$/u.test(value.runAttempt) &&
    typeof value.runId === "string" &&
    /^[1-9][0-9]*$/u.test(value.runId) &&
    value.runnerEnvironment === "github-hosted" &&
    isSourceRefForEvent(value.eventName, value.sourceRef) &&
    typeof value.sourceSha === "string" &&
    candidatePattern.test(value.sourceSha) &&
    typeof value.workflowSha === "string" &&
    candidatePattern.test(value.workflowSha);
}

function parseMediaResourcesRecord(value, gate, candidate, now) {
  if (
    !hasExactKeys(value, [
      "candidate",
      "command",
      "completedAt",
      "exitCode",
      "id",
      "outputSha256",
      "outputText",
      "provenance",
      "schemaVersion",
      "startedAt",
      "target",
    ]) ||
    value.schemaVersion !== 1 ||
    value.candidate !== candidate ||
    value.command !== gate.command ||
    value.id !== gate.id ||
    value.target !== gate.target ||
    value.exitCode !== 0 ||
    typeof value.outputText !== "string" ||
    value.outputText.length === 0 ||
    typeof value.outputSha256 !== "string" ||
    !sha256Pattern.test(value.outputSha256) ||
    sha256(value.outputText) !== value.outputSha256 ||
    !validTimestamp(value.startedAt) ||
    !validTimestamp(value.completedAt) ||
    Date.parse(value.completedAt) < Date.parse(value.startedAt) ||
    Date.parse(value.completedAt) - Date.parse(value.startedAt) >
      maxLaneDurationMs ||
    Date.parse(value.completedAt) > now.getTime() + maxClockSkewMs ||
    now.getTime() - Date.parse(value.completedAt) > maxEvidenceAgeMs ||
    !isMediaResourcesProvenance(value.provenance, gate)
  ) {
    throw new Error("Media resources trusted evidence is invalid");
  }
  return value;
}

export async function validateMediaResourcesTrustedEvidence(options) {
  const now = options.now instanceof Date ? options.now : new Date();
  const { files } = options.files === undefined
    ? await collectFiles(options.evidenceRoot)
    : { files: options.files };
  const records = [];
  try {
    for (const gate of MEDIA_RESOURCES_AUDIT_GATES) {
      const path = uniqueFile(files, `media-resources/${gate.id}.json`);
      const bytes = await readRegularFile(path);
      records.push({
        filePath: path,
        gate,
        record: parseMediaResourcesRecord(
          JSON.parse(bytes.toString("utf8")),
          gate,
          options.candidate,
          now,
        ),
      });
    }
  } catch (error) {
    return error instanceof Error &&
        error.message.startsWith("Expected one Standard pipeline evidence file for")
      ? "missing"
      : "invalid";
  }

  const verifyRun = options.verifyRun ?? createGitHubRunVerifier();
  const verifyAttestation =
    options.verifyAttestation ?? verifyMediaResourcesGitHubAttestation;
  for (const { filePath, gate, record } of records) {
    const [attestationVerified, runVerified] = await Promise.all([
      verifyAttestation({ filePath, gate, record }),
      verifyRun({
        record,
        verify: ({ jobs, record: currentRecord, run }) =>
          verifyMediaResourcesGitHubRunData({
            gate,
            jobs,
            record: currentRecord,
            run,
          }),
      }),
    ]);
    if (!attestationVerified || !runVerified) return "invalid";
  }
  return "pass";
}

function spawnInherited(executable, args, options) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(executable, args, {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal !== null) {
        reject(new Error(`Standard pipeline CI command terminated by ${signal}`));
        return;
      }
      resolvePromise(code ?? 1);
    });
  });
}

async function currentCandidate(repositoryRoot) {
  const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  const candidate = stdout.trim();
  if (!candidatePattern.test(candidate)) {
    throw new Error("Unable to resolve the Standard pipeline candidate commit");
  }
  return candidate;
}

function ciInvocations(preset) {
  if (preset === "quick-create") {
    const invocation = resolvePnpmInvocation([
      "exec",
      "playwright",
      "test",
      "tests/e2e/quick-create.electron.spec.ts",
    ]);
    return [{
      ...invocation,
      id: "quick-create-e2e",
    }];
  }
  if (preset === "package-smoke") {
    return [
      {
        args: [
          join(defaultRepositoryRoot, "scripts", "verify-package.mjs"),
          "release",
        ],
        executable: process.execPath,
        id: "verify-package",
      },
      {
        args: [
          join(defaultRepositoryRoot, "scripts", "verify-package.mjs"),
          "--smoke",
          "release",
        ],
        executable: process.execPath,
        id: "package-smoke",
      },
    ];
  }
  throw new TypeError("Unknown Standard pipeline CI command preset");
}

export async function runStandardPipelineCiCommand(options = {}) {
  const repositoryRoot = options.repositoryRoot ?? defaultRepositoryRoot;
  const definition = laneDefinitions[options.lane];
  if (
    definition === undefined ||
    (
      options.preset === "quick-create" &&
      !options.lane.startsWith("standard-pipeline-quick-create-")
    ) ||
    (
      options.preset === "package-smoke" &&
      !options.lane.startsWith("standard-pipeline-package-smoke-")
    )
  ) {
    throw new TypeError("Standard pipeline CI command lane does not match its preset");
  }
  const candidate = await currentCandidate(repositoryRoot);
  const expectedCandidate = process.env.ONEPIX_STANDARD_PIPELINE_CANDIDATE;
  if (
    expectedCandidate !== undefined &&
    expectedCandidate !== candidate
  ) {
    throw new Error("Standard pipeline CI command candidate does not match the checkout");
  }
  const directory = join(
    repositoryRoot,
    "test-results",
    "standard-pipeline",
    candidate,
    "ci",
  );
  const outputPath = join(directory, `${options.lane}.json`);
  const auditPath = join(directory, `.${options.lane}.audit.jsonl`);
  await mkdir(directory, { recursive: true });
  const startedAt = new Date().toISOString();
  const commands = [];
  let auditResult;
  let failure;
  try {
    const audited = await runWithStandardPipelineNetworkAudit(async (env) => {
      for (const invocation of ciInvocations(options.preset)) {
        const commandStartedAt = new Date().toISOString();
        const exitCode = await spawnInherited(
          invocation.executable,
          invocation.args,
          {
            cwd: repositoryRoot,
            env: {
              ...env,
              ...(options.preset === "quick-create"
                ? { ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES: "1" }
                : {}),
            },
          },
        );
        commands.push({
          completedAt: new Date().toISOString(),
          exitCode,
          id: invocation.id,
          startedAt: commandStartedAt,
        });
        if (exitCode !== 0) {
          return exitCode;
        }
      }
      return 0;
    }, { auditPath, env: process.env });
    auditResult = audited.audit;
    if (audited.value !== 0) {
      failure = new Error(`Standard pipeline CI command failed with exit ${audited.value}`);
    }
  } catch (error) {
    failure = error;
  }
  const summary = {
    candidate,
    commands,
    completedAt: new Date().toISOString(),
    externalIoAttempts: auditResult?.attempts ?? "NOT_AVAILABLE",
    lane: options.lane,
    networkDenialReadyProcesses:
      auditResult?.readyProcesses ?? "NOT_AVAILABLE",
    schemaVersion: 1,
    startedAt,
    status: failure === undefined ? "PASS" : "FAIL",
  };
  await writeJsonAtomic(outputPath, summary);
  if (failure !== undefined) throw failure;
  return { outputPath, summary };
}

function trustedStatus(value) {
  if (value === "success") return "PASS";
  if (value === "failure") return "FAIL";
  if (value === "cancelled") return "CANCELLED";
  return "CAPACITY_BLOCKED";
}

function provenanceFromEnvironment(lane) {
  const definition = laneDefinitions[lane];
  const provenance = {
    eventName: process.env.GITHUB_EVENT_NAME,
    job: process.env.GITHUB_JOB,
    jobName: process.env.ONEPIX_STANDARD_PIPELINE_JOB_NAME,
    kind: "github-actions-oidc",
    repository: process.env.GITHUB_REPOSITORY,
    runAttempt: process.env.GITHUB_RUN_ATTEMPT,
    runId: process.env.GITHUB_RUN_ID,
    runnerEnvironment: process.env.RUNNER_ENVIRONMENT,
    sourceRef: process.env.GITHUB_REF,
    sourceSha: process.env.GITHUB_SHA,
    workflowRef: process.env.GITHUB_WORKFLOW_REF,
    workflowSha: process.env.GITHUB_WORKFLOW_SHA,
  };
  if (
    process.env.GITHUB_ACTIONS !== "true" ||
    definition === undefined ||
    provenance.job !== definition.job ||
    provenance.jobName !== definition.jobName
  ) {
    throw new Error("Standard pipeline trusted records require the fixed GitHub Actions job");
  }
  return provenance;
}

async function projectRepeatSummary(path, candidate) {
  const summary = parseRepeatSummary(
    JSON.parse((await readRegularFile(path)).toString("utf8")),
    candidate,
  );
  return projectRepeatSummaryValue(summary);
}

function projectRepeatSummaryValue(summary) {
  return {
    attempts: summary.attempts.map((attempt) => ({
      attempt: attempt.attempt,
      candidate: attempt.candidate,
      runId: attempt.runId,
      status: attempt.status,
    })),
    candidate: summary.candidate,
    status: summary.status,
  };
}

export async function recordTrustedStandardPipelineEvidence(options = {}) {
  const repositoryRoot = options.repositoryRoot ?? defaultRepositoryRoot;
  const lane = options.lane;
  const candidate = process.env.ONEPIX_STANDARD_PIPELINE_CANDIDATE;
  if (typeof candidate !== "string" || !candidatePattern.test(candidate)) {
    throw new Error("Standard pipeline trusted record candidate is invalid");
  }
  if (await currentCandidate(repositoryRoot) !== candidate) {
    throw new Error("Standard pipeline trusted record candidate does not match the checkout");
  }
  const status = trustedStatus(process.env.ONEPIX_STANDARD_PIPELINE_LANE_STATUS);
  const evidence = [];
  let repeat = null;
  for (const path of recordEvidencePaths(lane, candidate)) {
    const absolutePath = join(repositoryRoot, path);
    try {
      const bytes = await readRegularFile(absolutePath);
      evidence.push({ path, sha256: sha256(bytes) });
      if (lane === "standard-pipeline-repeat") {
        repeat = await projectRepeatSummary(absolutePath, candidate);
      }
    } catch (error) {
      if (status === "PASS") throw error;
    }
  }
  const completedAt = new Date().toISOString();
  const record = createTrustedLaneRecord({
    candidate,
    completedAt,
    evidence,
    lane,
    provenance: provenanceFromEnvironment(lane),
    repeat,
    startedAt: completedAt,
    status,
  });
  const outputPath = join(
    repositoryRoot,
    "test-results",
    "standard-pipeline",
    candidate,
    "trusted",
    `standard-pipeline-trusted-${lane}.json`,
  );
  await writeJsonAtomic(outputPath, record);
  return { outputPath, record };
}

function parseArguments(argv) {
  const values = argv[0] === "--" ? argv.slice(1) : [...argv];
  const result = {
    mode: "audit",
    requireComplete: false,
  };
  for (let index = 0; index < values.length; index += 1) {
    const flag = values[index];
    if (flag === "--record") {
      result.mode = "record";
      continue;
    }
    if (flag === "--require-complete") {
      result.requireComplete = true;
      continue;
    }
    if (["--ci-run", "--lane", "--trusted"].includes(flag)) {
      const value = values[index + 1];
      if (value === undefined) {
        throw new TypeError(`Missing value for ${flag}`);
      }
      if (flag === "--ci-run") {
        result.mode = "ci-run";
        result.preset = value;
      } else if (flag === "--lane") {
        result.lane = value;
      } else {
        result.trusted = value;
      }
      index += 1;
      continue;
    }
    throw new TypeError(`Unknown Standard pipeline audit argument: ${flag}`);
  }
  if (
    (result.mode === "record" || result.mode === "ci-run") &&
    result.lane === undefined
  ) {
    throw new TypeError("Standard pipeline CI mode requires --lane");
  }
  return result;
}

async function evidenceFilesAt(path) {
  try {
    return (await collectFiles(path)).files;
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

async function main() {
  const args = parseArguments(process.argv.slice(2));
  if (args.mode === "ci-run") {
    await runStandardPipelineCiCommand({ lane: args.lane, preset: args.preset });
    return;
  }
  if (args.mode === "record") {
    const result = await recordTrustedStandardPipelineEvidence({ lane: args.lane });
    process.stdout.write(`${result.outputPath}\n`);
    return;
  }

  const candidate = await currentCandidate(defaultRepositoryRoot);
  const trustedRoot = args.trusted === undefined
    ? undefined
    : resolve(defaultRepositoryRoot, args.trusted);
  const localFiles = trustedRoot === undefined
    ? await evidenceFilesAt(join(defaultRepositoryRoot, "test-results"))
    : await evidenceFilesAt(trustedRoot);
  const local = localFiles.length === 0
    ? "missing"
    : await validateLocalStandardPipelineEvidence({
      candidate,
      files: localFiles,
    });
  let mediaResourcesTrusted = "missing";
  let standardPipelineTrusted = [];
  if (trustedRoot !== undefined) {
    const trustedFiles = localFiles;
    [mediaResourcesTrusted, standardPipelineTrusted] = await Promise.all([
      validateMediaResourcesTrustedEvidence({
        candidate,
        files: trustedFiles,
      }),
      loadTrustedStandardPipelineEvidence({ files: trustedFiles }),
    ]);
  }
  const report = audit({
    candidate,
    local,
    mediaResourcesTrusted,
    standardPipelineTrusted,
  });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (args.requireComplete && !report.complete) {
    process.exitCode = 1;
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === scriptPath) {
  void main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}

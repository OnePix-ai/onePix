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

function reviewedRunStep(name, run, env) {
  return Object.freeze(env === undefined
    ? { name, run }
    : { env: Object.freeze(env), name, run });
}

function reviewedActionStep(uses, withInputs, name) {
  return Object.freeze(name === undefined
    ? { uses, with: Object.freeze(withInputs) }
    : { name, uses, with: Object.freeze(withInputs) });
}

const checkoutAction = "actions/checkout@11d5960a326750d5838078e36cf38b85af677262";
const setupNodeAction =
  "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020";
const pnpmSetupAction =
  "pnpm/action-setup@f40ffcd9367d9f12939873eb1018b921a783ffaa";
const uploadArtifactAction =
  "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02";
const downloadArtifactAction =
  "actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093";
const attestAction = "actions/attest@36051bcae73b7c2a8a6945a48cbf80953c6baa35";

const checkout = reviewedActionStep(checkoutAction, {
  ref: "${{ github.sha }}",
  "persist-credentials": false,
});
const localCheckout = reviewedActionStep(checkoutAction, {
  ref: "${{ github.sha }}",
  "fetch-depth": 0,
  "persist-credentials": false,
});
const setupNode = reviewedActionStep(setupNodeAction, { "node-version": "24" });

const protectedWorkflowSteps = Object.freeze({
  "local-audit": Object.freeze([
    localCheckout,
    setupNode,
    reviewedRunStep("Enable pnpm", "corepack enable"),
    reviewedRunStep("Install dependencies", "pnpm install --frozen-lockfile"),
    reviewedRunStep("Install Electron binary", "pnpm electron:install"),
    reviewedRunStep(
      "Provision target FFmpeg",
      "pnpm ffmpeg:provision -- --target darwin-x64",
    ),
    reviewedRunStep(
      "Verify target media runtime",
      "pnpm ffmpeg:verify -- --target darwin-x64",
    ),
    reviewedRunStep(
      "Assert dispatch policy",
      "node --import ./scripts/register-typescript-relative-loader.mjs scripts/m8/aggregate-audit.mjs assert-dispatch",
      {
        M8_APPROVE_PAID_MEDIA: "${{ inputs.approve_paid_media_smoke }}",
        M8_APPROVE_SIGNING: "${{ inputs.approve_signing_distribution }}",
        M8_CANDIDATE_SHA: "${{ inputs.candidate_sha }}",
        M8_CHANNEL: "${{ inputs.channel }}",
        M8_PROTECTED_ENVIRONMENT: "onepix-release-approval",
        M8_VERSION: "${{ inputs.version }}",
      },
    ),
    reviewedRunStep(
      "Release candidate",
      "pnpm release:candidate -- --channel rc --output test-results/m8/candidate.json",
    ),
    reviewedRunStep("Local gate and audit", "pnpm m8:gate\npnpm m8:audit"),
    reviewedActionStep(
      uploadArtifactAction,
      {
        name: "onepix-local-audit-${{ github.run_id }}-${{ github.run_attempt }}",
        path: "test-results/m8/**\ntest-results/m8/candidate.json\n",
        "if-no-files-found": "error",
        "retention-days": 1,
      },
      "Upload local audit evidence",
    ),
  ]),
  "package-target": Object.freeze([
    checkout,
    reviewedActionStep(pnpmSetupAction, {
      version: "11.7.0",
      run_install: false,
    }),
    reviewedActionStep(setupNodeAction, {
      "node-version": "24",
      cache: "pnpm",
      "cache-dependency-path": "pnpm-lock.yaml",
    }),
    reviewedRunStep("Install dependencies", "pnpm install --frozen-lockfile"),
    reviewedRunStep("Install Electron binary", "pnpm electron:install"),
    reviewedRunStep(
      "Provision target FFmpeg",
      "pnpm ffmpeg:provision -- --target ${{ matrix.runtime_target }}",
    ),
    reviewedRunStep(
      "Verify target media runtime",
      "pnpm ffmpeg:verify -- --target ${{ matrix.runtime_target }}",
    ),
    reviewedRunStep("Check production templates", "pnpm templates:check"),
    reviewedRunStep("Build desktop application", "pnpm --filter @onepix/desktop build"),
    reviewedRunStep(
      "Package release candidate",
      "pnpm package:release:${{ matrix.package_script }}",
    ),
    reviewedRunStep(
      "Verify target and collect lifecycle evidence",
      [
        "node --import ./scripts/register-typescript-relative-loader.mjs scripts/release/verify-target.mjs verify target-verification-request.json",
        "node --import ./scripts/register-typescript-relative-loader.mjs scripts/m8/lifecycle.mjs",
        "node --import ./scripts/register-typescript-relative-loader.mjs scripts/m8/check.mjs update-fixture",
        "node --import ./scripts/register-typescript-relative-loader.mjs scripts/m8/startup.mjs",
        "node --import ./scripts/register-typescript-relative-loader.mjs scripts/m8/paired-performance.mjs",
        "node --import ./scripts/register-typescript-relative-loader.mjs scripts/m8/long-run.mjs",
      ].join("\n"),
    ),
    reviewedRunStep(
      "Collect target evidence",
      "node --import ./scripts/register-typescript-relative-loader.mjs scripts/m8/trusted-evidence.mjs collect-target request.json",
    ),
    reviewedRunStep(
      "Write target checksums",
      "node --import ./scripts/register-typescript-relative-loader.mjs scripts/m8/trusted-evidence.mjs write-checksums candidate.json trusted/${{ matrix.runtime_target }}/target.json trusted/${{ matrix.runtime_target }}/subjects.sha256",
    ),
    reviewedActionStep(
      attestAction,
      { "subject-checksums": "trusted/${{ matrix.runtime_target }}/subjects.sha256" },
      "Attest target checksums",
    ),
    reviewedActionStep(
      attestAction,
      { "subject-path": "trusted/${{ matrix.runtime_target }}/target.json" },
      "Attest target evidence",
    ),
    reviewedActionStep(
      uploadArtifactAction,
      {
        name:
          "onepix-target-${{ matrix.runtime_target }}-${{ github.run_id }}-${{ github.run_attempt }}",
        path: "trusted/${{ matrix.runtime_target }}/**\nrelease/**\n",
        "if-no-files-found": "error",
        "retention-days": 1,
      },
      "Upload target evidence",
    ),
  ]),
  "real-media": Object.freeze([
    checkout,
    setupNode,
    reviewedRunStep("Enable pnpm", "corepack enable"),
    reviewedRunStep("Install dependencies", "pnpm install --frozen-lockfile"),
    reviewedRunStep("Install Electron binary", "pnpm electron:install"),
    reviewedRunStep(
      "Provision target FFmpeg",
      "pnpm ffmpeg:provision -- --target darwin-x64",
    ),
    reviewedRunStep(
      "Verify target media runtime",
      "pnpm ffmpeg:verify -- --target darwin-x64",
    ),
    reviewedRunStep(
      "Paid DashScope media smoke",
      "pnpm vitest run tests/smoke/m5e-media-rc.smoke.spec.ts",
      { ONEPIX_RC_DASHSCOPE_API_KEY: "${{ secrets.DASHSCOPE_API_KEY }}" },
    ),
  ]),
  "aggregate-audit": Object.freeze([
    checkout,
    setupNode,
    reviewedRunStep("Enable pnpm", "corepack enable"),
    reviewedRunStep("Install dependencies", "pnpm install --frozen-lockfile"),
    reviewedActionStep(
      downloadArtifactAction,
      {
        pattern: "onepix-target-*-${{ github.run_id }}-${{ github.run_attempt }}",
        path: "downloaded-targets",
        "merge-multiple": true,
      },
      "Download all target evidence",
    ),
    reviewedRunStep(
      "Verify attestations and create aggregate",
      [
        "gh attestation verify downloaded-targets --repo ${{ github.repository }}",
        "node --import ./scripts/register-typescript-relative-loader.mjs scripts/m8/aggregate-audit.mjs create aggregate-request.json",
      ].join("\n"),
      { GH_TOKEN: "${{ github.token }}" },
    ),
    reviewedActionStep(
      attestAction,
      { "subject-checksums": "trusted/aggregate-subjects.sha256" },
      "Attest aggregate checksums",
    ),
    reviewedActionStep(
      attestAction,
      { "subject-path": "trusted/aggregate.json" },
      "Attest aggregate evidence",
    ),
  ]),
  publish: Object.freeze([
    checkout,
    setupNode,
    reviewedRunStep("Enable pnpm", "corepack enable"),
    reviewedRunStep("Install dependencies", "pnpm install --frozen-lockfile"),
    reviewedActionStep(
      downloadArtifactAction,
      {
        pattern: "onepix-target-*-${{ github.run_id }}-${{ github.run_attempt }}",
        path: "verified-release",
        "merge-multiple": true,
      },
      "Download verified release bytes",
    ),
    reviewedRunStep(
      "Verify and publish",
      [
        "node --import ./scripts/register-typescript-relative-loader.mjs scripts/m8/trusted-evidence.mjs verify-publication publication-request.json",
        "gh release create v${M8_VERSION} --draft --verify-tag --repo ${{ github.repository }}",
        "gh release upload v${M8_VERSION} verified-release/* --repo ${{ github.repository }}",
        "gh release edit v${M8_VERSION} --draft=false --repo ${{ github.repository }}",
      ].join("\n"),
      {
        GH_TOKEN: "${{ github.token }}",
        M8_VERSION: "${{ inputs.version }}",
      },
    ),
  ]),
});

function failReviewedStepContract(jobId) {
  fail(
    `M8 ${jobId} reviewed step and command contract is invalid; exact checkout, ` +
      "pinned action, gate, audit, package build, target verification, evidence " +
      "collection, checksum, aggregate attestation verification, publication release " +
      "order, and no active directive, symlink, mutation, overwrite, or clobber are required",
  );
}

function normalizeReviewedRunBody(source, jobId) {
  if (typeof source !== "string") failReviewedStepContract(jobId);
  return source
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => {
      const normalized = line.replace(/[\t ]+$/u, "");
      if (/^[\t ]*#requires(?:\s|$)/iu.test(normalized)) {
        failReviewedStepContract(jobId);
      }
      return normalized;
    })
    .filter((line) => !/^[\t ]*(?:#|$)/u.test(line))
    .join("\n");
}

function assertReviewedStepPolicy(jobs) {
  for (const [jobId, expected] of Object.entries(protectedWorkflowSteps)) {
    const job = jobs[jobId];
    if (!Array.isArray(job?.steps)) fail("M8 workflow job steps are invalid");
    const actual = [];
    for (const step of job.steps) {
      if (!plainRecord(step)) fail("M8 workflow job steps are invalid");
      if (Object.hasOwn(step, "run")) {
        const run = normalizeReviewedRunBody(step.run, jobId);
        if (run.length === 0) {
          if (Object.keys(step).join("\n") !== "run") failReviewedStepContract(jobId);
          continue;
        }
        actual.push({ ...step, run });
      } else {
        actual.push(step);
      }
    }
    if (canonicalJson(actual) !== canonicalJson(expected)) {
      failReviewedStepContract(jobId);
    }
  }
}

function namedStepIndex(job, name) {
  return job.steps.findIndex((step) => step?.name === name);
}

function hasLegacyEnvironment(value) {
  if (Array.isArray(value)) return value.some(hasLegacyEnvironment);
  if (!plainRecord(value)) return false;
  return Object.entries(value).some(([key, nested]) =>
    key === "PIXELLE_REFERENCE_ROOT" || hasLegacyEnvironment(nested)
  );
}

function assertCheckoutPolicy(jobs) {
  for (const [jobId, job] of Object.entries(jobs)) {
    if (!Array.isArray(job?.steps)) fail("M8 workflow job steps are invalid");
    const checkouts = job.steps.filter((step) =>
      typeof step?.uses === "string" && step.uses.startsWith("actions/checkout@")
    );
    if (checkouts.length !== 1 || Object.hasOwn(checkouts[0]?.with ?? {}, "repository")) {
      fail(`M8 ${jobId} must use exactly one local checkout without a repository override`);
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
  assertCheckoutPolicy(value.jobs);
  assertReviewedStepPolicy(value.jobs);
  const localJob = value.jobs["local-audit"];
  if (
    !exactMapping(localJob.permissions, { contents: "read" }) ||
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
    namedStepIndex(packageJob, "Collect target evidence"),
    namedStepIndex(packageJob, "Write target checksums"),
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
  const aggregateTrustStepIndexes = [
    aggregateJob.steps.findIndex((step) =>
      typeof step?.uses === "string" && step.uses.startsWith("actions/download-artifact@")
    ),
    namedStepIndex(aggregateJob, "Verify attestations and create aggregate"),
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

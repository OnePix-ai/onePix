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

import { canonicalJson, writeCanonicalJsonAtomic } from "../../release/canonical-json.mjs";
import { assertReleaseObservationSafe } from "../../release/release-environment.mjs";
import {
  RELEASE_HARDENING_TRUSTED_TARGETS,
  parseReleaseHardeningGitHubEvidence,
  validateReleaseHardeningTrustedTargetSet,
  writeReleaseHardeningAttestationChecksums,
} from "./trusted-evidence.mjs";

export const RELEASE_HARDENING_LOCAL_PHASE_ORDER = Object.freeze([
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
    fail(`ReleaseHardening ${label} is invalid`);
  }
  return value;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function digest(value, label) {
  if (typeof value !== "string" || !digestPattern.test(value)) {
    fail(`ReleaseHardening ${label} digest is invalid`);
  }
  return value;
}

function timestamp(value, label) {
  if (
    typeof value !== "string" ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  ) {
    fail(`ReleaseHardening ${label} timestamp is invalid`);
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
    fail("ReleaseHardening aggregate trusted evidence is stale or has an invalid clock");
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
    value.phases.length !== RELEASE_HARDENING_LOCAL_PHASE_ORDER.length
  ) {
    fail("ReleaseHardening local gate evidence is incomplete");
  }
  for (const [index, phase] of value.phases.entries()) {
    exactKeys(phase, ["phase", "status"], "local gate phase");
    if (phase.phase !== RELEASE_HARDENING_LOCAL_PHASE_ORDER[index] || phase.status !== "PASS") {
      fail("ReleaseHardening local gate phase order or status is invalid");
    }
  }
  return Object.freeze(structuredClone(value));
}

function parsePriorEvidence(value) {
  exactKeys(value, [
    "media_resources_sha256",
    "standard_pipeline_sha256",
    "provider_platform_sha256",
    "specialized_pipelines_sha256",
    "desktop_workflows_sha256",
  ], "prior migration evidence");
  return Object.freeze(Object.fromEntries(
    Object.entries(value).map(([key, valueDigest]) => [key, digest(valueDigest, key)]),
  ));
}

function aggregateAttestationSubjects(targetDigests) {
  return Object.freeze(RELEASE_HARDENING_TRUSTED_TARGETS.map((target) => Object.freeze({
    name: `trusted/${target}.json`,
    sha256: targetDigests[target],
  })));
}

export function createReleaseHardeningAggregateAudit(input) {
  const candidate = releaseCandidateManifestV1Schema.parse(input.candidate_manifest);
  const createdAt = timestamp(input.created_at, "aggregate");
  const targets = validateReleaseHardeningTrustedTargetSet(input.target_records, {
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
    github: parseReleaseHardeningGitHubEvidence(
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
    targets: RELEASE_HARDENING_TRUSTED_TARGETS,
    trusted_status: "TRUSTED_PASS",
    version: candidate.version,
  });
  assertReleaseObservationSafe(record);
  return record;
}

export function validateReleaseHardeningAggregateAudit(value, options) {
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
    fail("ReleaseHardening aggregate trusted audit status is invalid");
  }
  const expected = createReleaseHardeningAggregateAudit({
    candidate_manifest: options.candidate_manifest,
    created_at: value.created_at,
    github: value.github,
    local_gate: options.local_gate,
    prior_evidence: value.prior_evidence,
    target_records: options.target_records,
  });
  if (canonicalJson(value) !== canonicalJson(expected)) {
    fail("ReleaseHardening aggregate attestation, digest, or identity evidence is invalid");
  }
  assertFresh(value.created_at, options.now ?? new Date());
  return expected;
}

export function assertReleaseHardeningDispatchPolicy(value) {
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
    fail("ReleaseHardening protected workflow dispatch identity or approval is invalid");
  }
  return Object.freeze({
    candidate_sha: candidate,
    channel: value.inputs.channel,
    version: value.inputs.version,
  });
}

function reviewedRunStep(name, run, env, condition) {
  const step = env === undefined
    ? { name, run }
    : { env: Object.freeze(env), name, run };
  return Object.freeze(condition === undefined ? step : { ...step, if: condition });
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
      "node --import ./scripts/register-typescript-relative-loader.mjs scripts/quality/release-hardening/aggregate-audit.mjs assert-dispatch",
      {
        RELEASE_HARDENING_APPROVE_PAID_MEDIA: "${{ inputs.approve_paid_media_smoke }}",
        RELEASE_HARDENING_APPROVE_SIGNING: "${{ inputs.approve_signing_distribution }}",
        RELEASE_HARDENING_CANDIDATE_SHA: "${{ inputs.candidate_sha }}",
        RELEASE_HARDENING_CHANNEL: "${{ inputs.channel }}",
        RELEASE_HARDENING_PROTECTED_ENVIRONMENT: "onepix-release-approval",
        RELEASE_HARDENING_VERSION: "${{ inputs.version }}",
      },
    ),
    reviewedRunStep(
      "Release candidate",
      "pnpm release:candidate -- --channel rc --output test-results/release-hardening/candidate.json",
    ),
    reviewedRunStep("Local gate and audit", "pnpm release-hardening:gate\npnpm release-hardening:audit"),
    reviewedActionStep(
      uploadArtifactAction,
      {
        name: "onepix-local-audit-${{ github.run_id }}-${{ github.run_attempt }}",
        path: "test-results/release-hardening/**\ntest-results/release-hardening/candidate.json\n",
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
    reviewedRunStep(
      "Install pinned Rust toolchain",
      "rustup toolchain install 1.85.1 --profile minimal --target ${{ matrix.rust_target }}",
    ),
    reviewedRunStep("Install dependencies", "pnpm install --frozen-lockfile"),
    reviewedRunStep("Install Electron binary", "pnpm electron:install"),
    reviewedRunStep(
      "Provision target FFmpeg",
      "pnpm ffmpeg:provision -- --target ${{ matrix.runtime_target }}",
      undefined,
      "matrix.runtime_target != 'linux-x64'",
    ),
    reviewedRunStep(
      "Verify target media runtime",
      "pnpm ffmpeg:verify -- --target ${{ matrix.runtime_target }}",
      undefined,
      "matrix.runtime_target != 'linux-x64'",
    ),
    reviewedRunStep(
      "Fetch locked native dependencies",
      "cargo +1.85.1 fetch --locked --manifest-path native/onepix-fs-guard/Cargo.toml --target ${{ matrix.rust_target }}",
    ),
    reviewedRunStep(
      "Test native filesystem guard",
      "cargo +1.85.1 test --locked --manifest-path native/onepix-fs-guard/Cargo.toml --target ${{ matrix.rust_target }}",
    ),
    reviewedRunStep(
      "Build native filesystem guard",
      "pnpm native-fs-guard:build -- --target ${{ matrix.runtime_target }}",
    ),
    reviewedRunStep(
      "Verify native filesystem guard",
      "pnpm native-fs-guard:verify -- --target ${{ matrix.runtime_target }}",
    ),
    reviewedRunStep(
      "Smoke native filesystem guard",
      "pnpm native-fs-guard:smoke -- --target ${{ matrix.runtime_target }} --output trusted/${{ matrix.runtime_target }}/native-smoke.json",
    ),
    reviewedRunStep("Verify native supply-chain inventory", "pnpm supply-chain:check"),
    reviewedRunStep("Check production templates", "pnpm templates:check"),
    reviewedRunStep("Build desktop application", "pnpm --filter @onepix/desktop build"),
    reviewedRunStep(
      "Package release candidate",
      "pnpm package:release:${{ matrix.package_script }}",
    ),
    reviewedRunStep(
      "Verify release target",
      "node --import ./scripts/register-typescript-relative-loader.mjs scripts/release/verify-target.mjs verify target-verification-request.json",
    ),
      reviewedRunStep(
        "Verify target and collect lifecycle evidence",
        [
          "node --import ./scripts/register-typescript-relative-loader.mjs scripts/quality/release-hardening/lifecycle.mjs",
          "node --import ./scripts/register-typescript-relative-loader.mjs scripts/quality/release-hardening/check.mjs update-fixture",
          "node --import ./scripts/register-typescript-relative-loader.mjs scripts/quality/release-hardening/startup.mjs",
          "node --import ./scripts/register-typescript-relative-loader.mjs scripts/quality/release-hardening/paired-performance.mjs",
          "node --import ./scripts/register-typescript-relative-loader.mjs scripts/quality/release-hardening/long-run.mjs",
        ].join("\n"),
      undefined,
      "matrix.runtime_target != 'linux-x64'",
    ),
    reviewedRunStep(
      "Collect target evidence",
      "node --import ./scripts/register-typescript-relative-loader.mjs scripts/quality/release-hardening/trusted-evidence.mjs collect-target request.json",
    ),
    reviewedRunStep(
      "Write target checksums",
      "node --import ./scripts/register-typescript-relative-loader.mjs scripts/quality/release-hardening/trusted-evidence.mjs write-checksums candidate.json trusted/${{ matrix.runtime_target }}/target.json trusted/${{ matrix.runtime_target }}/subjects.sha256",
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
      "pnpm vitest run tests/smoke/provider-verification-media-rc.smoke.spec.ts",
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
        "node --import ./scripts/register-typescript-relative-loader.mjs scripts/quality/release-hardening/aggregate-audit.mjs create aggregate-request.json",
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
        "node --import ./scripts/register-typescript-relative-loader.mjs scripts/quality/release-hardening/trusted-evidence.mjs verify-publication publication-request.json",
        "gh release create v${RELEASE_HARDENING_VERSION} --draft --verify-tag --repo ${{ github.repository }}",
        "gh release upload v${RELEASE_HARDENING_VERSION} verified-release/* --repo ${{ github.repository }}",
        "gh release edit v${RELEASE_HARDENING_VERSION} --draft=false --repo ${{ github.repository }}",
      ].join("\n"),
      {
        GH_TOKEN: "${{ github.token }}",
        RELEASE_HARDENING_VERSION: "${{ inputs.version }}",
      },
    ),
  ]),
});

const protectedWorkflowContract = Object.freeze({
  name: "Desktop package evidence",
  on: Object.freeze({
    workflow_dispatch: Object.freeze({
      inputs: Object.freeze({
        approve_paid_media_smoke: Object.freeze({
          default: false,
          description: "Approve one paid DashScope video release-candidate smoke",
          required: true,
          type: "boolean",
        }),
        approve_signing_distribution: Object.freeze({
          default: false,
          description:
            "Confirm this exact candidate is legally approved for public distribution",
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
      }),
    }),
  }),
  permissions: Object.freeze({ contents: "read" }),
  env: Object.freeze({
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.autocrlf",
    GIT_CONFIG_VALUE_0: "false",
  }),
  jobs: Object.freeze({
    "local-audit": Object.freeze({
      name: "Local audit gate",
      "runs-on": "macos-15-intel",
      "timeout-minutes": 360,
      permissions: Object.freeze({ contents: "read" }),
      steps: protectedWorkflowSteps["local-audit"],
    }),
    "package-target": Object.freeze({
      name: "Package and verify (${{ matrix.runtime_target }})",
      needs: "local-audit",
      environment: "onepix-release-approval",
      "runs-on": "${{ matrix.runner }}",
      "timeout-minutes": 90,
      permissions: Object.freeze({
        attestations: "write",
        contents: "read",
        "id-token": "write",
      }),
      strategy: Object.freeze({
        "fail-fast": false,
        matrix: Object.freeze({
          include: Object.freeze([
            Object.freeze({
              package_script: "mac:x64",
              runner: "macos-15-intel",
              runtime_target: "darwin-x64",
              rust_target: "x86_64-apple-darwin",
            }),
            Object.freeze({
              package_script: "mac:arm64",
              runner: "macos-15",
              runtime_target: "darwin-arm64",
              rust_target: "aarch64-apple-darwin",
            }),
            Object.freeze({
              package_script: "win:x64",
              runner: "windows-2025",
              runtime_target: "win32-x64",
              rust_target: "x86_64-pc-windows-msvc",
            }),
            Object.freeze({
              package_script: "linux:x64",
              runner: "ubuntu-24.04",
              runtime_target: "linux-x64",
              rust_target: "x86_64-unknown-linux-gnu",
            }),
          ]),
        }),
      }),
      steps: protectedWorkflowSteps["package-target"],
    }),
    "real-media": Object.freeze({
      name: "Paid real-media smoke",
      if: "${{ inputs.approve_paid_media_smoke }}",
      needs: "local-audit",
      environment: "onepix-release-approval",
      "runs-on": "macos-15-intel",
      "timeout-minutes": 30,
      permissions: Object.freeze({ contents: "read" }),
      steps: protectedWorkflowSteps["real-media"],
    }),
    "aggregate-audit": Object.freeze({
      name: "Aggregate trusted evidence",
      if: "${{ always() }}",
      needs: Object.freeze(["local-audit", "package-target", "real-media"]),
      environment: "onepix-release-approval",
      "runs-on": "ubuntu-24.04",
      "timeout-minutes": 30,
      permissions: Object.freeze({
        attestations: "write",
        contents: "read",
        "id-token": "write",
      }),
      steps: protectedWorkflowSteps["aggregate-audit"],
    }),
    publish: Object.freeze({
      name: "Publish verified release",
      if: "${{ needs.aggregate-audit.result == 'success' }}",
      needs: Object.freeze(["package-target", "aggregate-audit"]),
      environment: "onepix-release-approval",
      "runs-on": "ubuntu-24.04",
      "timeout-minutes": 30,
      permissions: Object.freeze({ contents: "write" }),
      steps: protectedWorkflowSteps.publish,
    }),
  }),
});

function failReviewedWorkflowContract() {
  fail(
    "ReleaseHardening reviewed workflow execution contract is invalid; exact dispatch inputs, root " +
      "environment, job context, runner, condition, timeout, dependency, permission, " +
      "matrix, checkout, pinned action, command, step, local gate and audit, package " +
      "target evidence collection, checksum and aggregate attestation verification, " +
      "and publication draft release order without link, symlink, wrapper, directive, " +
      "rebuild, mutation, new bytes, overwrite, replace, or clobber are required",
  );
}

function normalizeReviewedRunBody(source) {
  if (typeof source !== "string") failReviewedWorkflowContract();
  return source
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => {
      const normalized = line.replace(/[\t ]+$/u, "");
      if (
        /^[\t ]*#requires(?:\s|$)/iu.test(normalized) ||
        (/^[\t ]*#/u.test(normalized) && normalized.includes("${{"))
      ) {
        failReviewedWorkflowContract();
      }
      return normalized;
    })
    .filter((line) => !/^[\t ]*(?:#|$)/u.test(line))
    .join("\n");
}

function normalizeReviewedWorkflow(value) {
  if (!plainRecord(value) || !plainRecord(value.jobs)) {
    failReviewedWorkflowContract();
  }
  const jobs = Object.create(null);
  for (const [jobId, job] of Object.entries(value.jobs)) {
    if (!plainRecord(job) || !Array.isArray(job.steps)) {
      failReviewedWorkflowContract();
    }
    const steps = [];
    for (const step of job.steps) {
      if (!plainRecord(step)) failReviewedWorkflowContract();
      if (Object.hasOwn(step, "run")) {
        const run = normalizeReviewedRunBody(step.run);
        if (run.length === 0) {
          if (Object.keys(step).length !== 1) failReviewedWorkflowContract();
          continue;
        }
        steps.push({ ...step, run });
      } else {
        steps.push(step);
      }
    }
    jobs[jobId] = { ...job, steps };
  }
  return { ...value, jobs };
}

export function assertReleaseHardeningWorkflowPolicy(value) {
  const normalized = normalizeReviewedWorkflow(value);
  try {
    if (canonicalJson(normalized) !== canonicalJson(protectedWorkflowContract)) {
      failReviewedWorkflowContract();
    }
  } catch (error) {
    if (error instanceof TypeError && error.message.startsWith("ReleaseHardening ")) throw error;
    failReviewedWorkflowContract();
  }
  return Object.freeze({
    jobs: Object.freeze(Object.keys(normalized.jobs)),
    targets: RELEASE_HARDENING_TRUSTED_TARGETS,
  });
}

export async function writeReleaseHardeningAggregateAudit(path, record) {
  await writeCanonicalJsonAtomic(path, record, {
    prefix: ".onepix-release-hardening-trusted-aggregate-",
  });
}

async function readCanonicalEvidenceFile(path, label) {
  if (typeof path !== "string" || path.length === 0 || path.includes("\0")) {
    fail(`ReleaseHardening ${label} path is invalid`);
  }
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    fail(`ReleaseHardening ${label} must be a regular file`);
  }
  const source = await readFile(path, "utf8");
  if (Buffer.byteLength(source) !== metadata.size) {
    fail(`ReleaseHardening ${label} changed while it was read`);
  }
  let value;
  try {
    value = JSON.parse(source);
  } catch {
    fail(`ReleaseHardening ${label} JSON is invalid`);
  }
  if (source !== `${canonicalJson(value)}\n`) {
    fail(`ReleaseHardening ${label} is not canonical JSON`);
  }
  return value;
}

export async function createReleaseHardeningAggregateAuditFromRequest(value, options = {}) {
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
    value.target_record_paths.length !== RELEASE_HARDENING_TRUSTED_TARGETS.length ||
    typeof value.attestation_checksum_path !== "string" ||
    value.attestation_checksum_path.length === 0 ||
    value.attestation_checksum_path.includes("\0") ||
    typeof value.output_path !== "string" ||
    value.output_path.length === 0 ||
    value.output_path.includes("\0")
  ) {
    fail("ReleaseHardening aggregate creation request is incomplete");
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
  const record = createReleaseHardeningAggregateAudit({
    candidate_manifest: candidate,
    created_at: value.created_at,
    github: value.github,
    local_gate: localGate,
    prior_evidence: priorEvidence,
    target_records: targetRecords,
  });
  validateReleaseHardeningAggregateAudit(record, {
    candidate_manifest: candidate,
    local_gate: localGate,
    now: options.now,
    target_records: targetRecords,
  });
  await writeReleaseHardeningAggregateAudit(value.output_path, record);
  await writeReleaseHardeningAttestationChecksums(
    value.attestation_checksum_path,
    record.attestation_subjects,
  );
  return record;
}

async function runCli(args) {
  const values = args.filter((value) => value !== "--");
  if (values.length === 2 && values[0] === "create") {
    const request = JSON.parse(await readFile(values[1], "utf8"));
    const record = await createReleaseHardeningAggregateAuditFromRequest(request);
    process.stdout.write(
      `RELEASE_HARDENING_AGGREGATE_AUDIT_PASS targets=${record.targets.length} trusted=${record.trusted_status}\n`,
    );
    return;
  }
  if (values.length === 1 && values[0] === "assert-dispatch") {
    const version = process.env.RELEASE_HARDENING_VERSION;
    if (typeof version !== "string") fail("ReleaseHardening workflow version input is missing");
    let tagSha;
    try {
      const result = await execFileAsync(
        "git",
        ["rev-parse", "--verify", `refs/tags/v${version}^{commit}`],
        { encoding: "utf8", maxBuffer: 1024 * 1024 },
      );
      tagSha = result.stdout.trim();
    } catch {
      fail(`ReleaseHardening protected workflow requires tag v${version}`);
    }
    const result = assertReleaseHardeningDispatchPolicy({
      environment: process.env.RELEASE_HARDENING_PROTECTED_ENVIRONMENT,
      inputs: {
        approve_paid_media_smoke: process.env.RELEASE_HARDENING_APPROVE_PAID_MEDIA === "true",
        approve_signing_distribution: process.env.RELEASE_HARDENING_APPROVE_SIGNING === "true",
        candidate_sha: process.env.RELEASE_HARDENING_CANDIDATE_SHA,
        channel: process.env.RELEASE_HARDENING_CHANNEL,
        version,
      },
      ref: process.env.GITHUB_REF,
      repository: process.env.GITHUB_REPOSITORY,
      sha: process.env.GITHUB_SHA,
      tag_sha: tagSha,
    });
    process.stdout.write(
      `RELEASE_HARDENING_PROTECTED_DISPATCH_PASS candidate=${result.candidate_sha} version=${result.version} channel=${result.channel}\n`,
    );
    return;
  }
  if (values.length === 2 && values[0] === "verify-workflow") {
    const workflow = parseYaml(await readFile(values[1], "utf8"));
    assertReleaseHardeningWorkflowPolicy(workflow);
    process.stdout.write("RELEASE_HARDENING_WORKFLOW_POLICY_PASS jobs=5 targets=4\n");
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

import { lstat, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createProviderCoreEvidenceStore } from "../provider-core/evidence-store.mjs";
import {
  captureProviderCoreBootstrapSnapshot,
  createProviderCoreExecutionContext,
} from "../provider-core/execution-context.mjs";
import { captureProviderCoreGitSnapshot } from "../provider-core/git-snapshot.mjs";
import { canonicalJson, parseJsonExact, sha256 } from "../provider-core/evidence-schema.mjs";
import {
  validateProviderCoreTrustedEvidence as validateProviderCoreTrustedEvidenceDefault,
  verifyProviderCoreAttestation,
} from "../provider-core/audit.runtime.mjs";
import {
  PROVIDER_VERIFICATION_GATE_PHASES,
  PROVIDER_VERIFICATION_REPEAT_ATTEMPTS,
  parseProviderVerificationAttemptRecord,
  parseProviderVerificationAuditRecord,
  parseProviderVerificationCoverageRecord,
  parseProviderVerificationFixtureMatrixRecord,
  parseProviderVerificationGateRecord,
  parseProviderVerificationGenerationRecord,
  parseProviderVerificationPhaseRecord,
  parseProviderVerificationRepeatRecord,
  sameProviderVerificationIdentity,
} from "./local-evidence.mjs";
import {
  parseProviderVerificationMediaSubject,
  parseProviderVerificationTrustedWrapper,
} from "./media-evidence.mjs";
import { assertProviderVerificationSafeEvidenceBytes } from "./redaction.mjs";

const repositoryRootDefault = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const PROVIDER_VERIFICATION_MAX_EVIDENCE_AGE_MS = 24 * 60 * 60 * 1_000;
const maximumEvidenceBytes = 16 * 1_024 * 1_024;
const maximumTrustedFileBytes = 1 * 1_024 * 1_024;
const trustedProviderVerificationFiles = Object.freeze([
  "local-gate.json",
  "provider-verification-local-gate.json",
  "provider-verification-media-subject.json",
  "media-rc.json",
]);

function isNotFound(error) {
  return error !== null && typeof error === "object" && error.code === "ENOENT";
}

function exactKeys(value, keys) {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key));
}

async function exactEvidence(store, path, parser) {
  const bytes = await store.readRegularBounded(path, maximumEvidenceBytes);
  return Object.freeze({ bytes, record: parser(parseJsonExact(bytes)) });
}

function expectedLocalFiles(includeAudit = true) {
  return Object.freeze([
    ...(includeAudit ? ["audit.json"] : []),
    "coverage.json",
    "fixture-matrix-result.json",
    "fixture-matrix.json",
    "gate.json",
    "generation.json",
    "repeat-summary.json",
    ...PROVIDER_VERIFICATION_GATE_PHASES.flatMap((_phase, index) => {
      const number = String(index + 1).padStart(2, "0");
      return [`phase-${number}.json`, `phase-${number}.log`];
    }),
    ...Array.from({ length: PROVIDER_VERIFICATION_REPEAT_ATTEMPTS }, (_value, index) => {
      const number = String(index + 1).padStart(2, "0");
      return [`attempt-${number}.json`, `attempt-${number}-result.json`];
    }).flat(),
  ].sort());
}

export function assertFreshProviderVerificationEvidence(completedAt, now = new Date()) {
  const completed = Date.parse(completedAt);
  const current = now instanceof Date ? now.getTime() : Number(now);
  if (
    !Number.isFinite(completed) ||
    !Number.isFinite(current) ||
    completed > current ||
    current - completed > PROVIDER_VERIFICATION_MAX_EVIDENCE_AGE_MS
  ) throw new Error("ProviderVerification evidence is expired or future-dated");
}

async function assertExactTree(localRoot, store, includeAudit) {
  const files = await store.listRegularFilesBounded({
    maximumFiles: 96,
    maximumTotalBytes: 128 * 1_024 * 1_024,
  });
  const actual = files.map(({ relativePath }) => relativePath).sort();
  const expected = expectedLocalFiles(includeAudit);
  if (canonicalJson(actual) !== canonicalJson(expected)) {
    throw new Error("ProviderVerification local evidence set contains missing or unexpected files");
  }
  for (const file of files) {
    const metadata = await lstat(join(localRoot, file.relativePath));
    if (!metadata.isFile() || metadata.nlink !== 1) {
      throw new Error("ProviderVerification local evidence cannot contain hard-link aliases");
    }
  }
}

function assertBoundIdentity(expected, records) {
  for (const record of records) {
    if (record.candidate !== expected.candidate || !sameProviderVerificationIdentity(expected, record)) {
      throw new Error("ProviderVerification local evidence identity binding is invalid");
    }
  }
}

function assertCoverageBinding(phase, coverage) {
  if (
    phase.name !== "coverage" ||
    !exactKeys(phase.details, ["branches", "functions", "lines", "statements"]) ||
    coverage.completed_at !== phase.completed_at ||
    coverage.external_connections !== phase.external_connections ||
    coverage.paid_operations !== phase.paid_operations ||
    coverage.branches !== phase.details.branches ||
    coverage.functions !== phase.details.functions ||
    coverage.lines !== phase.details.lines ||
    coverage.statements !== phase.details.statements
  ) throw new Error("ProviderVerification coverage phase binding is invalid");
}

async function assertFixtureBinding(store, phase, matrix) {
  if (
    phase.name !== "fixture-matrix" ||
    !exactKeys(phase.details, ["report_path", "report_sha256", "requirement_count"]) ||
    matrix.completed_at !== phase.completed_at ||
    matrix.external_connections !== phase.external_connections ||
    matrix.paid_operations !== phase.paid_operations ||
    matrix.report_path !== phase.details.report_path ||
    matrix.report_sha256 !== phase.details.report_sha256 ||
    matrix.requirements.length !== phase.details.requirement_count
  ) throw new Error("ProviderVerification Fixture matrix phase binding is invalid");
  const report = await store.readRegularBounded(matrix.report_path, maximumEvidenceBytes);
  parseJsonExact(report);
  if (sha256(report) !== matrix.report_sha256) {
    throw new Error("ProviderVerification Fixture matrix report hash is invalid");
  }
}

function assertRepeatBinding(phase, repeat) {
  const expectedSafeResult = repeat.attempts[0].safe_result_sha256;
  const expectedScenarios = repeat.attempts[0].scenarios;
  if (
    phase.name !== "repeat" ||
    !exactKeys(phase.details, [
      "attempts",
      "paid_operations",
      "safe_result_sha256",
      "scenarios",
    ]) ||
    repeat.completed_at !== phase.completed_at ||
    repeat.external_connections !== phase.external_connections ||
    repeat.paid_operations !== phase.paid_operations ||
    phase.details.attempts !== PROVIDER_VERIFICATION_REPEAT_ATTEMPTS ||
    phase.details.paid_operations !== 0 ||
    phase.details.safe_result_sha256 !== expectedSafeResult ||
    canonicalJson(phase.details.scenarios) !== canonicalJson(expectedScenarios)
  ) throw new Error("ProviderVerification repeat phase binding is invalid");
}

async function assertAttempts(store, gate, repeat) {
  for (let index = 0; index < PROVIDER_VERIFICATION_REPEAT_ATTEMPTS; index += 1) {
    const number = String(index + 1).padStart(2, "0");
    const attempt = await exactEvidence(
      store,
      `attempt-${number}.json`,
      parseProviderVerificationAttemptRecord,
    );
    const output = await store.readRegularBounded(
      attempt.record.output_path,
      maximumEvidenceBytes,
    );
    parseJsonExact(output);
    const summary = repeat.attempts[index];
    if (
      attempt.record.attempt !== index + 1 ||
      !sameProviderVerificationIdentity(gate, attempt.record) ||
      sha256(output) !== attempt.record.output_sha256 ||
      attempt.record.external_connections !== summary.external_connections ||
      attempt.record.paid_operations !== summary.paid_operations ||
      attempt.record.safe_result_sha256 !== summary.safe_result_sha256 ||
      canonicalJson(attempt.record.scenarios) !== canonicalJson(summary.scenarios) ||
      attempt.record.status !== summary.status
    ) throw new Error("ProviderVerification repeat attempt identity, summary, or output hash is invalid");
  }
}

export async function validateProviderVerificationLocalEvidence(options) {
  if (![undefined, "gate"].includes(options.stage)) {
    throw new TypeError("ProviderVerification local evidence validation stage is invalid");
  }
  const gateOnly = options.stage === "gate";
  const localRoot = join(
    resolve(options.evidenceRoot),
    "test-results",
    "provider-verification",
    options.candidate,
    "local",
  );
  try {
    const metadata = await lstat(localRoot);
    if (!metadata.isDirectory()) throw new TypeError("ProviderVerification local evidence root is invalid");
  } catch (error) {
    if (isNotFound(error)) return "missing";
    throw error;
  }

  const store = await createProviderCoreEvidenceStore(localRoot, {
    trustedRoot: resolve(options.evidenceRoot),
  });
  await assertExactTree(localRoot, store, !gateOnly);

  const audit = gateOnly
    ? undefined
    : await exactEvidence(store, "audit.json", parseProviderVerificationAuditRecord);
  const gate = await exactEvidence(
    store,
    audit?.record.gate_path ?? "gate.json",
    parseProviderVerificationGateRecord,
  );
  const generation = await exactEvidence(store, "generation.json", parseProviderVerificationGenerationRecord);
  const coverage = await exactEvidence(store, "coverage.json", parseProviderVerificationCoverageRecord);
  const matrix = await exactEvidence(store, "fixture-matrix.json", parseProviderVerificationFixtureMatrixRecord);
  const repeat = await exactEvidence(store, "repeat-summary.json", parseProviderVerificationRepeatRecord);

  if (gate.record.candidate !== options.candidate) {
    throw new Error("ProviderVerification evidence is not bound to the candidate");
  }
  assertBoundIdentity(gate.record, [
    ...(audit === undefined ? [] : [audit.record]),
    generation.record,
    coverage.record,
    matrix.record,
    repeat.record,
  ]);
  if (audit !== undefined && sha256(gate.bytes) !== audit.record.gate_sha256) {
    throw new Error("ProviderVerification audit gate hash is invalid");
  }
  const expectedGenerationStatus = gateOnly ? "gate-passed" : "audited";
  if (generation.record.status !== expectedGenerationStatus) {
    throw new Error(`ProviderVerification local evidence generation is not ${expectedGenerationStatus}`);
  }
  if (
    (
      audit !== undefined &&
      Date.parse(audit.record.completed_at) < Date.parse(gate.record.completed_at)
    ) ||
    Date.parse(generation.record.updated_at) < Date.parse(gate.record.completed_at)
  ) throw new Error("ProviderVerification audit or generation time is invalid");

  const now = options.now ?? new Date();
  if (audit !== undefined) assertFreshProviderVerificationEvidence(audit.record.completed_at, now);
  assertFreshProviderVerificationEvidence(gate.record.completed_at, now);
  let previousCompleted = Date.parse(gate.record.started_at);
  const phases = [];
  for (const [index, reference] of gate.record.phases.entries()) {
    const phase = await exactEvidence(store, reference.path, parseProviderVerificationPhaseRecord);
    assertFreshProviderVerificationEvidence(phase.record.completed_at, now);
    if (
      sha256(phase.bytes) !== reference.sha256 ||
      !sameProviderVerificationIdentity(gate.record, phase.record) ||
      phase.record.index !== index + 1 ||
      Date.parse(phase.record.started_at) < previousCompleted ||
      Date.parse(phase.record.completed_at) > Date.parse(gate.record.completed_at)
    ) throw new Error("ProviderVerification phase order, identity, time, or hash is invalid");
    const output = await store.readRegularBounded(
      phase.record.output_path,
      maximumEvidenceBytes,
    );
    if (sha256(output) !== phase.record.output_sha256) {
      throw new Error("ProviderVerification phase output hash is invalid");
    }
    phases.push(phase.record);
    previousCompleted = Date.parse(phase.record.completed_at);
  }
  if (
    gate.record.started_at !== phases[0].started_at ||
    gate.record.completed_at !== phases.at(-1).completed_at
  ) throw new Error("ProviderVerification gate boundary time is invalid");

  await assertFixtureBinding(store, phases[3], matrix.record);
  assertCoverageBinding(phases[4], coverage.record);
  assertRepeatBinding(phases[5], repeat.record);
  await assertAttempts(store, gate.record, repeat.record);
  return "pass";
}

class ProviderVerificationExpiredEvidenceError extends Error {}

async function readProviderVerificationTrustedFiles(root) {
  const trustedRoot = join(root, "test-results", "provider-verification", "trusted");
  const metadata = await lstat(trustedRoot);
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw new Error("ProviderVerification trusted evidence root is invalid");
  }
  const names = (await readdir(trustedRoot)).sort();
  if (canonicalJson(names) !== canonicalJson([...trustedProviderVerificationFiles].sort())) {
    throw new Error("ProviderVerification trusted evidence set is incomplete or unexpected");
  }
  const store = await createProviderCoreEvidenceStore(trustedRoot, {
    trustedRoot: root,
  });
  const files = new Map();
  let totalBytes = 0;
  for (const name of trustedProviderVerificationFiles) {
    const path = join(trustedRoot, name);
    const fileMetadata = await lstat(path);
    if (
      fileMetadata.isSymbolicLink() ||
      !fileMetadata.isFile() ||
      fileMetadata.nlink !== 1
    ) throw new Error("ProviderVerification trusted evidence file is invalid");
    const bytes = await store.readRegularBounded(name, maximumTrustedFileBytes);
    totalBytes += bytes.byteLength;
    if (totalBytes > maximumEvidenceBytes) {
      throw new Error("ProviderVerification trusted evidence exceeds its byte budget");
    }
    files.set(name, Object.freeze({ bytes, path }));
  }
  return files;
}

function requireTrustedFile(files, name) {
  const file = files.get(name);
  if (file === undefined) throw new Error("ProviderVerification trusted evidence file is missing");
  return file;
}

function assertTrustedIdentity(record, options, lane) {
  if (
    record.lane !== lane ||
    record.candidate !== options.candidate ||
    record.repository !== options.repository ||
    record.run_id !== options.runId ||
    record.run_attempt !== options.runAttempt ||
    record.workflow_ref !== options.workflowRef ||
    record.workflow_sha !== options.workflowSha ||
    record.invocation_id !==
      `https://github.com/${options.repository}/actions/runs/${options.runId}/attempts/${options.runAttempt}`
  ) throw new Error("ProviderVerification trusted wrapper identity is invalid");
}

function assertTrustedFreshness(records, now) {
  try {
    for (const completedAt of records) assertFreshProviderVerificationEvidence(completedAt, now);
  } catch {
    throw new ProviderVerificationExpiredEvidenceError("ProviderVerification trusted evidence is expired");
  }
}

function assertWrapperAfterSubject(wrapper, subject) {
  if (Date.parse(wrapper.created_at) < Date.parse(subject.completed_at)) {
    throw new Error("ProviderVerification trusted wrapper predates its subject");
  }
}

export async function validateProviderVerificationTrustedEvidence(options) {
  const root = resolve(options.trustedRoot);
  try {
    if (
      options.workflowSha !== options.candidate ||
      options.producerResults?.contract !== "success" ||
      options.producerResults?.package !== "success" ||
      options.producerResults?.localGate !== "success" ||
      options.producerResults?.mediaRc !== "success"
    ) throw new Error("ProviderVerification trusted producer result is invalid");

    const validateProviderCore = options.validateProviderCoreTrustedEvidence ??
      validateProviderCoreTrustedEvidenceDefault;
    const providerCoreStatus = await validateProviderCore({
      attestationDependencies: options.attestationDependencies,
      candidate: options.candidate,
      producerResults: {
        contract: options.producerResults.contract,
        package: options.producerResults.package,
      },
      repository: options.repository,
      runAttempt: options.runAttempt,
      runId: options.runId,
      trustedRoot: root,
      verifyAttestation: options.verifyAttestation,
      workflowRef: options.workflowRef,
      workflowSha: options.workflowSha,
    });
    if (providerCoreStatus !== "pass") {
      return ["missing", "invalid", "attestation-invalid"].includes(providerCoreStatus)
        ? providerCoreStatus
        : "invalid";
    }

    const files = await readProviderVerificationTrustedFiles(root);
    const localWrapperFile = requireTrustedFile(files, "local-gate.json");
    const mediaWrapperFile = requireTrustedFile(files, "media-rc.json");
    const localSubjectFile = requireTrustedFile(files, "provider-verification-local-gate.json");
    const mediaSubjectFile = requireTrustedFile(files, "provider-verification-media-subject.json");
    assertProviderVerificationSafeEvidenceBytes([
      { bytes: localSubjectFile.bytes, name: "provider-verification-local-gate.json" },
      { bytes: mediaSubjectFile.bytes, name: "provider-verification-media-subject.json" },
    ]);

    const localWrapper = parseProviderVerificationTrustedWrapper(
      parseJsonExact(localWrapperFile.bytes, maximumTrustedFileBytes),
    );
    const mediaWrapper = parseProviderVerificationTrustedWrapper(
      parseJsonExact(mediaWrapperFile.bytes, maximumTrustedFileBytes),
    );
    assertTrustedIdentity(localWrapper, options, "local-gate");
    assertTrustedIdentity(mediaWrapper, options, "media-rc");
    if (
      sha256(localSubjectFile.bytes) !== localWrapper.subject_sha256 ||
      sha256(mediaSubjectFile.bytes) !== mediaWrapper.subject_sha256
    ) throw new Error("ProviderVerification trusted subject digest is invalid");

    const localSubject = parseProviderVerificationAuditRecord(
      parseJsonExact(localSubjectFile.bytes, maximumTrustedFileBytes),
    );
    const mediaSubject = parseProviderVerificationMediaSubject(
      parseJsonExact(mediaSubjectFile.bytes, maximumTrustedFileBytes),
    );
    if (
      localSubject.candidate !== options.candidate ||
      mediaSubject.candidate !== options.candidate ||
      localSubject.status !== "PASS"
    ) throw new Error("ProviderVerification trusted subject identity is invalid");
    assertWrapperAfterSubject(localWrapper, localSubject);
    assertWrapperAfterSubject(mediaWrapper, mediaSubject);
    if (mediaSubject.terminal_status === "SKIPPED") return "skipped";
    if (mediaSubject.terminal_status === "BUDGET_BLOCKED") {
      return "budget-blocked";
    }
    if (mediaSubject.terminal_status !== "PASSED") return "invalid";

    assertTrustedFreshness([
      localWrapper.created_at,
      mediaWrapper.created_at,
      localSubject.completed_at,
      mediaSubject.completed_at,
    ], options.now ?? new Date());
    const verify = options.verifyAttestation ?? verifyProviderCoreAttestation;
    for (const evidence of [
      {
        digest: sha256(localWrapperFile.bytes),
        path: localWrapperFile.path,
        record: localWrapper,
      },
      {
        digest: localWrapper.subject_sha256,
        path: localSubjectFile.path,
        record: localWrapper,
      },
      {
        digest: sha256(mediaWrapperFile.bytes),
        path: mediaWrapperFile.path,
        record: mediaWrapper,
      },
      {
        digest: mediaWrapper.subject_sha256,
        path: mediaSubjectFile.path,
        record: mediaWrapper,
      },
    ]) {
      if (!await verify(
        evidence.path,
        evidence.digest,
        evidence.record,
        options.attestationDependencies,
      )) return "attestation-invalid";
    }
    return "pass";
  } catch (error) {
    if (error instanceof ProviderVerificationExpiredEvidenceError) return "expired";
    if (isNotFound(error)) return "missing";
    return "invalid";
  }
}

function trustedBlocker(status) {
  if (status === "missing" || status === undefined) return "PROVIDER_VERIFICATION_TRUSTED_EVIDENCE_MISSING";
  if (status === "skipped") return "PROVIDER_VERIFICATION_MEDIA_RC_SKIPPED";
  if (status === "budget-blocked") return "PROVIDER_VERIFICATION_MEDIA_RC_BUDGET_BLOCKED";
  if (status === "expired") return "PROVIDER_VERIFICATION_TRUSTED_EVIDENCE_EXPIRED";
  if (status === "attestation-invalid") return "PROVIDER_VERIFICATION_TRUSTED_ATTESTATION_INVALID";
  return "PROVIDER_VERIFICATION_TRUSTED_EVIDENCE_INVALID";
}

export function auditProviderVerification(options = {}) {
  const localBlockers = [];
  if (options.candidateClean !== true) {
    localBlockers.push("PROVIDER_VERIFICATION_CANDIDATE_DIRTY_OR_CHANGED");
  }
  if (options.evidenceCandidate !== options.candidate) {
    localBlockers.push("PROVIDER_VERIFICATION_EVIDENCE_CANDIDATE_MISMATCH");
  }
  if (options.evidence !== "pass") {
    localBlockers.push(options.evidence === "missing"
      ? "PROVIDER_VERIFICATION_LOCAL_EVIDENCE_MISSING"
      : "PROVIDER_VERIFICATION_LOCAL_EVIDENCE_INVALID");
  }
  const localPass = localBlockers.length === 0;
  const blockers = [...localBlockers];
  if (options.trusted !== "pass") blockers.push(trustedBlocker(options.trusted));
  return Object.freeze({
    blockers: Object.freeze(blockers),
    local_status: localPass ? "LOCAL_PASS" : "LOCAL_FAILED",
    trusted_evidence_status:
      localPass && options.trusted === "pass"
        ? "TRUSTED_EVIDENCE_PASS"
        : "TRUSTED_EVIDENCE_BLOCKED",
  });
}

export function parseProviderVerificationAuditArgs(args) {
  const options = { requireTrusted: false };
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (value === "--require-trusted" && !options.requireTrusted) {
      options.requireTrusted = true;
    } else if (
      value === "--evidence" &&
      options.evidenceRoot === undefined &&
      typeof args[index + 1] === "string"
    ) {
      options.evidenceRoot = args[++index];
    } else if (
      value === "--trusted" &&
      options.trustedRoot === undefined &&
      typeof args[index + 1] === "string"
    ) {
      options.trustedRoot = args[++index];
    } else {
      throw new TypeError("ProviderVerification audit arguments are invalid");
    }
  }
  return Object.freeze(options);
}

export async function runProviderVerificationAudit(options = {}) {
  const requestedRepositoryRoot = resolve(
    options.repositoryRoot ?? repositoryRootDefault,
  );
  const context = options.executionContext ?? await createProviderCoreExecutionContext({
    repositoryRoot: requestedRepositoryRoot,
    requireGitHubCli:
      options.trustedRoot !== undefined &&
      options.verifyAttestation === undefined,
    snapshot: captureProviderCoreBootstrapSnapshot(options.runtime ?? process),
  }, options);
  const repositoryRoot = context.repositoryRoot;
  const trustedRoot = options.trustedRoot === undefined
    ? undefined
    : resolve(repositoryRoot, options.trustedRoot);
  const artifactRoot = resolve(
    options.evidenceRoot ?? trustedRoot ?? repositoryRoot,
  );
  const runGit = options.git === undefined
    ? options.runGit
    : async ({ args }) => Buffer.from(await options.git(args.slice(2)));
  const snapshot = await captureProviderCoreGitSnapshot(context, {
    ...(runGit === undefined ? {} : { runGit }),
    untrackedFiles: "all",
  });
  const evidence = snapshot.dirty
    ? "invalid"
    : await validateProviderVerificationLocalEvidence({
        candidate: snapshot.candidate,
        evidenceRoot: artifactRoot,
        now: options.now ?? new Date(),
      });
  const trusted = trustedRoot === undefined
    ? options.trustedEvidence ?? "missing"
    : await validateProviderVerificationTrustedEvidence({
        attestationDependencies: {
          ...options.attestationDependencies,
          cwd: repositoryRoot,
          env: context.environment,
          ghExecutable: context.ghExecutable,
        },
        candidate: snapshot.candidate,
        now: options.now,
        producerResults: options.producerResults ?? {
          contract: context.environment.ONEPIX_PROVIDER_CORE_CONTRACT_RESULT,
          localGate: context.environment.ONEPIX_PROVIDER_VERIFICATION_LOCAL_GATE_RESULT,
          mediaRc: context.environment.ONEPIX_PROVIDER_VERIFICATION_MEDIA_RC_RESULT,
          package: context.environment.ONEPIX_PROVIDER_CORE_PACKAGE_RESULT,
        },
        repository: options.repository ?? context.environment.GITHUB_REPOSITORY,
        runAttempt: options.runAttempt ?? context.environment.GITHUB_RUN_ATTEMPT,
        runId: options.runId ?? context.environment.GITHUB_RUN_ID,
        trustedRoot,
        validateProviderCoreTrustedEvidence: options.validateProviderCoreTrustedEvidence,
        verifyAttestation: options.verifyAttestation,
        workflowRef: options.workflowRef ?? context.environment.GITHUB_WORKFLOW_REF,
        workflowSha: options.workflowSha ?? context.environment.GITHUB_WORKFLOW_SHA,
      });
  const completed = await captureProviderCoreGitSnapshot(context, {
    ...(runGit === undefined ? {} : { runGit }),
    untrackedFiles: "all",
  });
  const candidateClean = !snapshot.dirty &&
    !completed.dirty &&
    completed.candidate === snapshot.candidate &&
    completed.safeSnapshotId === snapshot.safeSnapshotId;
  const result = auditProviderVerification({
    candidate: snapshot.candidate,
    candidateClean,
    evidence,
    evidenceCandidate: snapshot.candidate,
    trusted,
  });
  console.log(JSON.stringify({
    candidate: snapshot.candidate,
    evidence,
    trusted,
    ...result,
  }, null, 2));
  process.exitCode = result.local_status === "LOCAL_PASS" &&
      (!options.requireTrusted || result.trusted_evidence_status === "TRUSTED_EVIDENCE_PASS")
    ? 0
    : 1;
  return result;
}

import { lstat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createM5AEvidenceStore } from "./m5a/evidence-store.mjs";
import {
  captureM5ABootstrapSnapshot,
  createM5AExecutionContext,
} from "./m5a/execution-context.mjs";
import { captureM5AGitSnapshot } from "./m5a/git-snapshot.mjs";
import { canonicalJson, parseJsonExact, sha256 } from "./m5a/evidence-schema.mjs";
import {
  M5E_GATE_PHASES,
  M5E_REPEAT_ATTEMPTS,
  parseM5EAttemptRecord,
  parseM5EAuditRecord,
  parseM5ECoverageRecord,
  parseM5EFixtureMatrixRecord,
  parseM5EGateRecord,
  parseM5EGenerationRecord,
  parseM5EPhaseRecord,
  parseM5ERepeatRecord,
  sameM5EIdentity,
} from "./m5e/local-evidence.mjs";

const repositoryRootDefault = dirname(dirname(fileURLToPath(import.meta.url)));
export const M5E_MAX_EVIDENCE_AGE_MS = 24 * 60 * 60 * 1_000;
const maximumEvidenceBytes = 16 * 1_024 * 1_024;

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

function expectedLocalFiles() {
  return Object.freeze([
    "audit.json",
    "coverage.json",
    "fixture-matrix-result.json",
    "fixture-matrix.json",
    "gate.json",
    "generation.json",
    "repeat-summary.json",
    ...M5E_GATE_PHASES.flatMap((_phase, index) => {
      const number = String(index + 1).padStart(2, "0");
      return [`phase-${number}.json`, `phase-${number}.log`];
    }),
    ...Array.from({ length: M5E_REPEAT_ATTEMPTS }, (_value, index) => {
      const number = String(index + 1).padStart(2, "0");
      return [`attempt-${number}.json`, `attempt-${number}-result.json`];
    }).flat(),
  ].sort());
}

export function assertFreshM5EEvidence(completedAt, now = new Date()) {
  const completed = Date.parse(completedAt);
  const current = now instanceof Date ? now.getTime() : Number(now);
  if (
    !Number.isFinite(completed) ||
    !Number.isFinite(current) ||
    completed > current ||
    current - completed > M5E_MAX_EVIDENCE_AGE_MS
  ) throw new Error("M5E evidence is expired or future-dated");
}

async function assertExactTree(localRoot, store) {
  const files = await store.listRegularFilesBounded({
    maximumFiles: 96,
    maximumTotalBytes: 128 * 1_024 * 1_024,
  });
  const actual = files.map(({ relativePath }) => relativePath).sort();
  const expected = expectedLocalFiles();
  if (canonicalJson(actual) !== canonicalJson(expected)) {
    throw new Error("M5E local evidence set contains missing or unexpected files");
  }
  for (const file of files) {
    const metadata = await lstat(join(localRoot, file.relativePath));
    if (!metadata.isFile() || metadata.nlink !== 1) {
      throw new Error("M5E local evidence cannot contain hard-link aliases");
    }
  }
}

function assertBoundIdentity(expected, records) {
  for (const record of records) {
    if (record.candidate !== expected.candidate || !sameM5EIdentity(expected, record)) {
      throw new Error("M5E local evidence identity binding is invalid");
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
  ) throw new Error("M5E coverage phase binding is invalid");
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
  ) throw new Error("M5E Fixture matrix phase binding is invalid");
  const report = await store.readRegularBounded(matrix.report_path, maximumEvidenceBytes);
  parseJsonExact(report);
  if (sha256(report) !== matrix.report_sha256) {
    throw new Error("M5E Fixture matrix report hash is invalid");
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
    phase.details.attempts !== M5E_REPEAT_ATTEMPTS ||
    phase.details.paid_operations !== 0 ||
    phase.details.safe_result_sha256 !== expectedSafeResult ||
    canonicalJson(phase.details.scenarios) !== canonicalJson(expectedScenarios)
  ) throw new Error("M5E repeat phase binding is invalid");
}

async function assertAttempts(store, gate, repeat) {
  for (let index = 0; index < M5E_REPEAT_ATTEMPTS; index += 1) {
    const number = String(index + 1).padStart(2, "0");
    const attempt = await exactEvidence(
      store,
      `attempt-${number}.json`,
      parseM5EAttemptRecord,
    );
    const output = await store.readRegularBounded(
      attempt.record.output_path,
      maximumEvidenceBytes,
    );
    parseJsonExact(output);
    const summary = repeat.attempts[index];
    if (
      attempt.record.attempt !== index + 1 ||
      !sameM5EIdentity(gate, attempt.record) ||
      sha256(output) !== attempt.record.output_sha256 ||
      attempt.record.external_connections !== summary.external_connections ||
      attempt.record.paid_operations !== summary.paid_operations ||
      attempt.record.safe_result_sha256 !== summary.safe_result_sha256 ||
      canonicalJson(attempt.record.scenarios) !== canonicalJson(summary.scenarios) ||
      attempt.record.status !== summary.status
    ) throw new Error("M5E repeat attempt identity, summary, or output hash is invalid");
  }
}

export async function validateM5ELocalEvidence(options) {
  const localRoot = join(
    resolve(options.evidenceRoot),
    "test-results",
    "m5e",
    options.candidate,
    "local",
  );
  try {
    const metadata = await lstat(localRoot);
    if (!metadata.isDirectory()) throw new TypeError("M5E local evidence root is invalid");
  } catch (error) {
    if (isNotFound(error)) return "missing";
    throw error;
  }

  const store = await createM5AEvidenceStore(localRoot, {
    trustedRoot: resolve(options.evidenceRoot),
  });
  await assertExactTree(localRoot, store);

  const audit = await exactEvidence(store, "audit.json", parseM5EAuditRecord);
  const gate = await exactEvidence(store, audit.record.gate_path, parseM5EGateRecord);
  const generation = await exactEvidence(store, "generation.json", parseM5EGenerationRecord);
  const coverage = await exactEvidence(store, "coverage.json", parseM5ECoverageRecord);
  const matrix = await exactEvidence(store, "fixture-matrix.json", parseM5EFixtureMatrixRecord);
  const repeat = await exactEvidence(store, "repeat-summary.json", parseM5ERepeatRecord);

  if (gate.record.candidate !== options.candidate) {
    throw new Error("M5E evidence is not bound to the candidate");
  }
  assertBoundIdentity(gate.record, [
    audit.record,
    generation.record,
    coverage.record,
    matrix.record,
    repeat.record,
  ]);
  if (sha256(gate.bytes) !== audit.record.gate_sha256) {
    throw new Error("M5E audit gate hash is invalid");
  }
  if (generation.record.status !== "audited") {
    throw new Error("M5E local evidence generation is not audited");
  }
  if (
    Date.parse(audit.record.completed_at) < Date.parse(gate.record.completed_at) ||
    Date.parse(generation.record.updated_at) < Date.parse(gate.record.completed_at)
  ) throw new Error("M5E audit or generation time is invalid");

  const now = options.now ?? new Date();
  assertFreshM5EEvidence(audit.record.completed_at, now);
  assertFreshM5EEvidence(gate.record.completed_at, now);
  let previousCompleted = Date.parse(gate.record.started_at);
  const phases = [];
  for (const [index, reference] of gate.record.phases.entries()) {
    const phase = await exactEvidence(store, reference.path, parseM5EPhaseRecord);
    assertFreshM5EEvidence(phase.record.completed_at, now);
    if (
      sha256(phase.bytes) !== reference.sha256 ||
      !sameM5EIdentity(gate.record, phase.record) ||
      phase.record.index !== index + 1 ||
      Date.parse(phase.record.started_at) < previousCompleted ||
      Date.parse(phase.record.completed_at) > Date.parse(gate.record.completed_at)
    ) throw new Error("M5E phase order, identity, time, or hash is invalid");
    const output = await store.readRegularBounded(
      phase.record.output_path,
      maximumEvidenceBytes,
    );
    if (sha256(output) !== phase.record.output_sha256) {
      throw new Error("M5E phase output hash is invalid");
    }
    phases.push(phase.record);
    previousCompleted = Date.parse(phase.record.completed_at);
  }
  if (
    gate.record.started_at !== phases[0].started_at ||
    gate.record.completed_at !== phases.at(-1).completed_at
  ) throw new Error("M5E gate boundary time is invalid");

  await assertFixtureBinding(store, phases[3], matrix.record);
  assertCoverageBinding(phases[4], coverage.record);
  assertRepeatBinding(phases[5], repeat.record);
  await assertAttempts(store, gate.record, repeat.record);
  return "pass";
}

function trustedBlocker(status) {
  if (status === "missing" || status === undefined) return "M5E_TRUSTED_EVIDENCE_MISSING";
  if (status === "skipped") return "M5E_MEDIA_RC_SKIPPED";
  if (status === "budget-blocked") return "M5E_MEDIA_RC_BUDGET_BLOCKED";
  return "M5E_TRUSTED_EVIDENCE_INVALID";
}

export function auditM5E(options = {}) {
  const localBlockers = [];
  if (options.candidateClean !== true) {
    localBlockers.push("M5E_CANDIDATE_DIRTY_OR_CHANGED");
  }
  if (options.evidenceCandidate !== options.candidate) {
    localBlockers.push("M5E_EVIDENCE_CANDIDATE_MISMATCH");
  }
  if (options.evidence !== "pass") {
    localBlockers.push(options.evidence === "missing"
      ? "M5E_LOCAL_EVIDENCE_MISSING"
      : "M5E_LOCAL_EVIDENCE_INVALID");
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

export function parseM5EAuditArgs(args) {
  const options = { requireTrusted: false };
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (value === "--require-trusted" && !options.requireTrusted) {
      options.requireTrusted = true;
    } else if (
      value === "--trusted" &&
      options.trustedRoot === undefined &&
      typeof args[index + 1] === "string"
    ) {
      options.trustedRoot = args[++index];
    } else {
      throw new TypeError("M5E audit arguments are invalid");
    }
  }
  return Object.freeze(options);
}

export async function runM5EAudit(options = {}) {
  const repositoryRoot = resolve(options.repositoryRoot ?? repositoryRootDefault);
  const context = options.executionContext ?? await createM5AExecutionContext({
    repositoryRoot,
    snapshot: captureM5ABootstrapSnapshot(options.runtime ?? process),
  }, options);
  const snapshot = await captureM5AGitSnapshot(context, { untrackedFiles: "all" });
  const evidence = snapshot.dirty
    ? "invalid"
    : await validateM5ELocalEvidence({
        candidate: snapshot.candidate,
        evidenceRoot: options.evidenceRoot ?? repositoryRoot,
        now: options.now ?? new Date(),
      });
  const completed = await captureM5AGitSnapshot(context, { untrackedFiles: "all" });
  const candidateClean = !snapshot.dirty &&
    !completed.dirty &&
    completed.candidate === snapshot.candidate &&
    completed.safeSnapshotId === snapshot.safeSnapshotId;
  const result = auditM5E({
    candidate: snapshot.candidate,
    candidateClean,
    evidence,
    evidenceCandidate: snapshot.candidate,
    trusted: options.trustedEvidence ?? "missing",
  });
  console.log(JSON.stringify({ candidate: snapshot.candidate, ...result }, null, 2));
  process.exitCode = result.local_status === "LOCAL_PASS" &&
      (!options.requireTrusted || result.trusted_evidence_status === "TRUSTED_EVIDENCE_PASS")
    ? 0
    : 1;
  return result;
}

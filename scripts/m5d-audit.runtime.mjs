import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createPROVIDER_COREEvidenceStore,
  readPROVIDER_COREEvidenceRecord,
  writePROVIDER_COREEvidenceAtomic,
} from "./quality/provider-core/evidence-store.mjs";
import {
  capturePROVIDER_COREBootstrapSnapshot,
  createPROVIDER_COREExecutionContext,
} from "./quality/provider-core/execution-context.mjs";
import { capturePROVIDER_COREGitSnapshot } from "./quality/provider-core/git-snapshot.mjs";
import { parseJsonExact, sha256 } from "./quality/provider-core/evidence-schema.mjs";
import {
  M5D_EVIDENCE_SCHEMA_VERSION,
  M5D_GATE_PHASES,
  M5D_REPEAT_ATTEMPTS,
  createM5DGenerationRecord,
  parseM5DAttemptRecord,
  parseM5DAuditRecord,
  parseM5DCoverageRecord,
  parseM5DGateRecord,
  parseM5DGenerationRecord,
  parseM5DPhaseRecord,
  parseM5DRepeatRecord,
  parseM5DRepeatReport,
  sameM5DIdentity,
} from "./m5d/evidence.mjs";
import { assertNoM5DSourceMaterial } from "./m5d/package-policy.mjs";

const repositoryRootDefault = dirname(dirname(fileURLToPath(import.meta.url)));
export const M5D_MAX_EVIDENCE_AGE_MS = 24 * 60 * 60 * 1_000;

async function exactEvidence(path, parser) {
  const bytes = await readFile(path);
  return { bytes, record: parser(parseJsonExact(bytes)) };
}

export function assertFreshM5DEvidence(completedAt, now = new Date()) {
  const completed = Date.parse(completedAt);
  const current = now instanceof Date ? now.getTime() : Number(now);
  if (
    !Number.isFinite(completed) ||
    !Number.isFinite(current) ||
    completed > current ||
    current - completed > M5D_MAX_EVIDENCE_AGE_MS
  ) throw new Error("M5D phase evidence is expired");
}

export async function validateM5DLocalEvidence(options) {
  const localRoot = join(
    resolve(options.evidenceRoot),
    "test-results",
    "m5d",
    options.candidate,
    "local",
  );
  let coverage;
  let generation;
  let gate;
  let repeat;
  try {
    coverage = await exactEvidence(join(localRoot, "coverage.json"), parseM5DCoverageRecord);
    generation = await exactEvidence(join(localRoot, "generation.json"), parseM5DGenerationRecord);
    repeat = await exactEvidence(join(localRoot, "repeat-summary.json"), parseM5DRepeatRecord);
  } catch (error) {
    if (error?.code === "ENOENT") return "missing";
    throw error;
  }
  try {
    gate = await exactEvidence(join(localRoot, "gate.json"), parseM5DGateRecord);
  } catch (error) {
    if (error?.code === "ENOENT") {
      throw new Error("M5D full gate phase evidence is missing");
    }
    throw error;
  }
  if (
    coverage.record.candidate !== options.candidate ||
    gate.record.candidate !== options.candidate ||
    generation.record.candidate !== options.candidate ||
    repeat.record.candidate !== options.candidate
  ) throw new Error("M5D evidence is not bound to the candidate");
  if (
    !sameM5DIdentity(gate.record, coverage.record) ||
    !sameM5DIdentity(gate.record, generation.record) ||
    !sameM5DIdentity(gate.record, repeat.record)
  ) throw new Error("M5D local evidence generation binding is invalid");
  if (!["gate-passed", "audited"].includes(generation.record.status)) {
    throw new Error("M5D local evidence generation is not gate-passed");
  }
  const store = await createPROVIDER_COREEvidenceStore(localRoot, {
    trustedRoot: resolve(options.evidenceRoot),
  });
  const files = await store.listRegularFilesBounded({
    maximumFiles: 128,
    maximumTotalBytes: 128 * 1024 * 1024,
  });
  const names = files.map(({ relativePath }) => relativePath).sort();
  const expected = [
    "coverage.json",
    "gate.json",
    "generation.json",
    "repeat-summary.json",
    ...M5D_GATE_PHASES.flatMap((_phase, index) => {
      const number = String(index + 1).padStart(2, "0");
      return [`phase-${number}.json`, `phase-${number}.log`];
    }),
    ...Array.from({ length: M5D_REPEAT_ATTEMPTS }, (_value, index) => {
      const number = String(index + 1).padStart(2, "0");
      return [`attempt-${number}.json`, `attempt-${number}-result.json`];
    }).flat(),
  ];
  const hasAudit = names.includes("audit.json");
  if (hasAudit) expected.push("audit.json");
  expected.sort();
  if (JSON.stringify(names) !== JSON.stringify(expected)) {
    throw new Error("M5D local evidence set contains missing or unexpected files");
  }
  const now = options.now ?? new Date();
  assertFreshM5DEvidence(gate.record.completed_at, now);
  let previousCompleted = Date.parse(gate.record.started_at);
  const validatedPhases = [];
  for (const [index, reference] of gate.record.phases.entries()) {
    const phase = await exactEvidence(join(localRoot, reference.path), parseM5DPhaseRecord);
    assertFreshM5DEvidence(phase.record.completed_at, now);
    if (
      sha256(phase.bytes) !== reference.sha256 ||
      !sameM5DIdentity(gate.record, phase.record) ||
      phase.record.index !== index + 1 ||
      Date.parse(phase.record.started_at) < previousCompleted ||
      Date.parse(phase.record.completed_at) > Date.parse(gate.record.completed_at)
    ) throw new Error("M5D phase order, identity, time, or hash is invalid");
    const output = await readFile(join(localRoot, phase.record.output_path));
    if (sha256(output) !== phase.record.output_sha256) {
      throw new Error("M5D phase output hash is invalid");
    }
    validatedPhases.push(phase.record);
    previousCompleted = Date.parse(phase.record.completed_at);
  }
  const coveragePhase = validatedPhases[3];
  if (
    coveragePhase?.name !== "coverage" ||
    coverage.record.completed_at !== coveragePhase.completed_at ||
    coverage.record.external_connections !== coveragePhase.external_connections ||
    coverage.record.lines !== coveragePhase.details.lines ||
    coverage.record.branches !== coveragePhase.details.branches ||
    coverage.record.functions !== coveragePhase.details.functions ||
    coverage.record.statements !== coveragePhase.details.statements
  ) throw new Error("M5D coverage phase binding is invalid");
  const repeatPhase = validatedPhases[4];
  if (
    repeatPhase?.name !== "repeat" ||
    repeat.record.completed_at !== repeatPhase.completed_at ||
    repeat.record.external_connections !== repeatPhase.external_connections ||
    repeat.record.paid_operations !== repeatPhase.details.paid_operations ||
    repeat.record.attempts.length !== repeatPhase.details.attempts
  ) throw new Error("M5D repeat phase binding is invalid");
  for (let index = 0; index < M5D_REPEAT_ATTEMPTS; index += 1) {
    const number = String(index + 1).padStart(2, "0");
    const attempt = await exactEvidence(
      join(localRoot, `attempt-${number}.json`),
      parseM5DAttemptRecord,
    );
    const output = await readFile(join(localRoot, attempt.record.output_path));
    if (
      attempt.record.attempt !== index + 1 ||
      !sameM5DIdentity(gate.record, attempt.record) ||
      sha256(output) !== attempt.record.output_sha256
    ) throw new Error("M5D repeat attempt identity or output hash is invalid");
    const tests = parseM5DRepeatReport(output);
    if (JSON.stringify(tests) !== JSON.stringify(attempt.record.tests)) {
      throw new Error("M5D repeat attempt report and evidence disagree");
    }
  }
  if (hasAudit) {
    const audit = await exactEvidence(join(localRoot, "audit.json"), parseM5DAuditRecord);
    if (
      !sameM5DIdentity(gate.record, audit.record) ||
      Date.parse(audit.record.completed_at) < Date.parse(gate.record.completed_at)
    ) throw new Error("M5D audit identity or time is invalid");
  }
  return "pass";
}

export function auditM5D(options = {}) {
  const blockers = [];
  if (options.candidateClean !== true) blockers.push("M5D_CANDIDATE_DIRTY_OR_CHANGED");
  if (options.evidenceCandidate !== options.candidate) {
    blockers.push("M5D_EVIDENCE_CANDIDATE_MISMATCH");
  }
  if (options.evidence !== "pass") {
    blockers.push(options.evidence === "missing"
      ? "M5D_LOCAL_EVIDENCE_MISSING"
      : "M5D_LOCAL_EVIDENCE_INVALID");
  }
  if (options.packageScan !== "pass") {
    blockers.push(options.packageScan === "missing"
      ? "M5D_PACKAGE_SCAN_MISSING"
      : "M5D_PACKAGE_SCAN_INVALID");
  }
  return Object.freeze({
    blockers,
    local_status: blockers.length === 0 ? "LOCAL_PASS" : "LOCAL_FAILED",
    trusted_ci_status: "DEFERRED_NOT_RUN",
  });
}

export async function scanM5DProductionSources(repositoryRoot) {
  const roots = [
    join(repositoryRoot, "apps", "desktop", "src"),
    join(repositoryRoot, "packages", "provider-adapters", "src"),
  ];
  let files = 0;
  let bytes = 0;
  for (const root of roots) {
    const store = await createPROVIDER_COREEvidenceStore(root);
    const entries = await store.listRegularFilesBounded({
      maximumFiles: 4_096,
      maximumTotalBytes: 64 * 1024 * 1024,
    });
    for (const entry of entries) {
      if (!/\.(?:c|m)?(?:j|t)sx?$/iu.test(entry.relativePath)) continue;
      const source = await readFile(entry.path);
      files += 1;
      bytes += source.length;
      if (files > 4_096 || bytes > 64 * 1024 * 1024) {
        throw new RangeError("M5D production source scan exceeds bounds");
      }
      assertNoM5DSourceMaterial(entry.path.slice(repositoryRoot.length + 1), source);
    }
  }
  return "pass";
}

export async function runM5DAudit(options = {}) {
  const repositoryRoot = resolve(options.repositoryRoot ?? repositoryRootDefault);
  const context = options.executionContext ?? await createPROVIDER_COREExecutionContext({
    repositoryRoot,
    snapshot: capturePROVIDER_COREBootstrapSnapshot(options.runtime ?? process),
  }, options);
  const snapshot = await capturePROVIDER_COREGitSnapshot(context, { untrackedFiles: "all" });
  let evidence = "invalid";
  let packageScan = "invalid";
  if (!snapshot.dirty) {
    evidence = await validateM5DLocalEvidence({
      candidate: snapshot.candidate,
      evidenceRoot: options.evidenceRoot ?? repositoryRoot,
      now: options.now ?? new Date(),
    });
    packageScan = await scanM5DProductionSources(repositoryRoot);
  }
  const completed = await capturePROVIDER_COREGitSnapshot(context, { untrackedFiles: "all" });
  const candidateClean = !snapshot.dirty &&
    !completed.dirty &&
    completed.candidate === snapshot.candidate &&
    completed.safeSnapshotId === snapshot.safeSnapshotId;
  const result = auditM5D({
    candidate: snapshot.candidate,
    candidateClean,
    evidence,
    evidenceCandidate: snapshot.candidate,
    packageScan,
  });
  if (result.local_status === "LOCAL_PASS") {
    const localRoot = join(
      resolve(options.evidenceRoot ?? repositoryRoot),
      "test-results",
      "m5d",
      snapshot.candidate,
      "local",
    );
    const store = await createPROVIDER_COREEvidenceStore(localRoot, {
      trustedRoot: resolve(options.evidenceRoot ?? repositoryRoot),
    });
    const gate = await readPROVIDER_COREEvidenceRecord(store, "gate.json", parseM5DGateRecord);
    const completedAt = (options.now ?? (() => new Date()))();
    const timestamp = completedAt instanceof Date
      ? completedAt.toISOString()
      : new Date(completedAt).toISOString();
    await writePROVIDER_COREEvidenceAtomic(store, "audit.json", {
      candidate: gate.candidate,
      completed_at: timestamp,
      generation_id: gate.generation_id,
      kind: "audit",
      local_status: "LOCAL_PASS",
      safe_snapshot_id: gate.safe_snapshot_id,
      safe_snapshot_sha256: gate.safe_snapshot_sha256,
      schema_version: M5D_EVIDENCE_SCHEMA_VERSION,
      status: "PASS",
      trusted_ci_status: "DEFERRED_NOT_RUN",
    });
    await writePROVIDER_COREEvidenceAtomic(store, "generation.json", createM5DGenerationRecord({
      candidate: gate.candidate,
      generationId: gate.generation_id,
      safeSnapshotId: gate.safe_snapshot_id,
      safeSnapshotSha256: gate.safe_snapshot_sha256,
      status: "audited",
      updatedAt: timestamp,
    }));
  }
  console.log(JSON.stringify({ candidate: snapshot.candidate, ...result }, null, 2));
  process.exitCode = result.local_status === "LOCAL_PASS" ? 0 : 1;
  return result;
}

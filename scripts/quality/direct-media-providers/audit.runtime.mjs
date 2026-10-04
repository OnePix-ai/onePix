import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createProviderCoreEvidenceStore,
  readProviderCoreEvidenceRecord,
  writeProviderCoreEvidenceAtomic,
} from "../provider-core/evidence-store.mjs";
import {
  captureProviderCoreBootstrapSnapshot,
  createProviderCoreExecutionContext,
} from "../provider-core/execution-context.mjs";
import { captureProviderCoreGitSnapshot } from "../provider-core/git-snapshot.mjs";
import { parseJsonExact, sha256 } from "../provider-core/evidence-schema.mjs";
import {
  DIRECT_MEDIA_PROVIDERS_EVIDENCE_SCHEMA_VERSION,
  DIRECT_MEDIA_PROVIDERS_GATE_PHASES,
  DIRECT_MEDIA_PROVIDERS_REPEAT_ATTEMPTS,
  createDirectMediaProvidersGenerationRecord,
  parseDirectMediaProvidersAttemptRecord,
  parseDirectMediaProvidersAuditRecord,
  parseDirectMediaProvidersCoverageRecord,
  parseDirectMediaProvidersGateRecord,
  parseDirectMediaProvidersGenerationRecord,
  parseDirectMediaProvidersPhaseRecord,
  parseDirectMediaProvidersRepeatRecord,
  parseDirectMediaProvidersRepeatReport,
  sameDirectMediaProvidersIdentity,
} from "./evidence.mjs";
import { assertNoDirectMediaProvidersSourceMaterial } from "./package-policy.mjs";

const repositoryRootDefault = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
export const DIRECT_MEDIA_PROVIDERS_MAX_EVIDENCE_AGE_MS = 24 * 60 * 60 * 1_000;

async function exactEvidence(path, parser) {
  const bytes = await readFile(path);
  return { bytes, record: parser(parseJsonExact(bytes)) };
}

export function assertFreshDirectMediaProvidersEvidence(completedAt, now = new Date()) {
  const completed = Date.parse(completedAt);
  const current = now instanceof Date ? now.getTime() : Number(now);
  if (
    !Number.isFinite(completed) ||
    !Number.isFinite(current) ||
    completed > current ||
    current - completed > DIRECT_MEDIA_PROVIDERS_MAX_EVIDENCE_AGE_MS
  ) throw new Error("Direct media providers phase evidence is expired");
}

export async function validateDirectMediaProvidersLocalEvidence(options) {
  const localRoot = join(
    resolve(options.evidenceRoot),
    "test-results",
    "direct-media-providers",
    options.candidate,
    "local",
  );
  let coverage;
  let generation;
  let gate;
  let repeat;
  try {
    coverage = await exactEvidence(join(localRoot, "coverage.json"), parseDirectMediaProvidersCoverageRecord);
    generation = await exactEvidence(join(localRoot, "generation.json"), parseDirectMediaProvidersGenerationRecord);
    repeat = await exactEvidence(join(localRoot, "repeat-summary.json"), parseDirectMediaProvidersRepeatRecord);
  } catch (error) {
    if (error?.code === "ENOENT") return "missing";
    throw error;
  }
  try {
    gate = await exactEvidence(join(localRoot, "gate.json"), parseDirectMediaProvidersGateRecord);
  } catch (error) {
    if (error?.code === "ENOENT") {
      throw new Error("Direct media providers full gate phase evidence is missing");
    }
    throw error;
  }
  if (
    coverage.record.candidate !== options.candidate ||
    gate.record.candidate !== options.candidate ||
    generation.record.candidate !== options.candidate ||
    repeat.record.candidate !== options.candidate
  ) throw new Error("Direct media providers evidence is not bound to the candidate");
  if (
    !sameDirectMediaProvidersIdentity(gate.record, coverage.record) ||
    !sameDirectMediaProvidersIdentity(gate.record, generation.record) ||
    !sameDirectMediaProvidersIdentity(gate.record, repeat.record)
  ) throw new Error("Direct media providers local evidence generation binding is invalid");
  if (!["gate-passed", "audited"].includes(generation.record.status)) {
    throw new Error("Direct media providers local evidence generation is not gate-passed");
  }
  const store = await createProviderCoreEvidenceStore(localRoot, {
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
    ...DIRECT_MEDIA_PROVIDERS_GATE_PHASES.flatMap((_phase, index) => {
      const number = String(index + 1).padStart(2, "0");
      return [`phase-${number}.json`, `phase-${number}.log`];
    }),
    ...Array.from({ length: DIRECT_MEDIA_PROVIDERS_REPEAT_ATTEMPTS }, (_value, index) => {
      const number = String(index + 1).padStart(2, "0");
      return [`attempt-${number}.json`, `attempt-${number}-result.json`];
    }).flat(),
  ];
  const hasAudit = names.includes("audit.json");
  if (hasAudit) expected.push("audit.json");
  expected.sort();
  if (JSON.stringify(names) !== JSON.stringify(expected)) {
    throw new Error("Direct media providers local evidence set contains missing or unexpected files");
  }
  const now = options.now ?? new Date();
  assertFreshDirectMediaProvidersEvidence(gate.record.completed_at, now);
  let previousCompleted = Date.parse(gate.record.started_at);
  const validatedPhases = [];
  for (const [index, reference] of gate.record.phases.entries()) {
    const phase = await exactEvidence(join(localRoot, reference.path), parseDirectMediaProvidersPhaseRecord);
    assertFreshDirectMediaProvidersEvidence(phase.record.completed_at, now);
    if (
      sha256(phase.bytes) !== reference.sha256 ||
      !sameDirectMediaProvidersIdentity(gate.record, phase.record) ||
      phase.record.index !== index + 1 ||
      Date.parse(phase.record.started_at) < previousCompleted ||
      Date.parse(phase.record.completed_at) > Date.parse(gate.record.completed_at)
    ) throw new Error("Direct media providers phase order, identity, time, or hash is invalid");
    const output = await readFile(join(localRoot, phase.record.output_path));
    if (sha256(output) !== phase.record.output_sha256) {
      throw new Error("Direct media providers phase output hash is invalid");
    }
    validatedPhases.push(phase.record);
    previousCompleted = Date.parse(phase.record.completed_at);
  }
  const coveragePhase = validatedPhases[4];
  if (
    coveragePhase?.name !== "coverage" ||
    coverage.record.completed_at !== coveragePhase.completed_at ||
    coverage.record.external_connections !== coveragePhase.external_connections ||
    coverage.record.lines !== coveragePhase.details.lines ||
    coverage.record.branches !== coveragePhase.details.branches
  ) throw new Error("Direct media providers coverage phase binding is invalid");
  const repeatPhase = validatedPhases[5];
  if (
    repeatPhase?.name !== "repeat" ||
    repeat.record.completed_at !== repeatPhase.completed_at ||
    repeat.record.external_connections !== repeatPhase.external_connections ||
    repeat.record.attempts.length !== repeatPhase.details.attempts
  ) throw new Error("Direct media providers repeat phase binding is invalid");
  for (let index = 0; index < DIRECT_MEDIA_PROVIDERS_REPEAT_ATTEMPTS; index += 1) {
    const number = String(index + 1).padStart(2, "0");
    const attempt = await exactEvidence(
      join(localRoot, `attempt-${number}.json`),
      parseDirectMediaProvidersAttemptRecord,
    );
    const output = await readFile(join(localRoot, attempt.record.output_path));
    if (
      attempt.record.attempt !== index + 1 ||
      !sameDirectMediaProvidersIdentity(gate.record, attempt.record) ||
      sha256(output) !== attempt.record.output_sha256
    ) throw new Error("Direct media providers repeat attempt identity or output hash is invalid");
    const tests = parseDirectMediaProvidersRepeatReport(output);
    if (JSON.stringify(tests) !== JSON.stringify(attempt.record.tests)) {
      throw new Error("Direct media providers repeat attempt report and evidence disagree");
    }
  }
  if (hasAudit) {
    const audit = await exactEvidence(join(localRoot, "audit.json"), parseDirectMediaProvidersAuditRecord);
    if (
      !sameDirectMediaProvidersIdentity(gate.record, audit.record) ||
      Date.parse(audit.record.completed_at) < Date.parse(gate.record.completed_at)
    ) throw new Error("Direct media providers audit identity or time is invalid");
  }
  return "pass";
}

export function auditDirectMediaProviders(options = {}) {
  const blockers = [];
  if (options.candidateClean !== true) blockers.push("DIRECT_MEDIA_PROVIDERS_CANDIDATE_DIRTY_OR_CHANGED");
  if (options.evidenceCandidate !== options.candidate) {
    blockers.push("DIRECT_MEDIA_PROVIDERS_EVIDENCE_CANDIDATE_MISMATCH");
  }
  if (options.evidence !== "pass") {
    blockers.push(options.evidence === "missing"
      ? "DIRECT_MEDIA_PROVIDERS_LOCAL_EVIDENCE_MISSING"
      : "DIRECT_MEDIA_PROVIDERS_LOCAL_EVIDENCE_INVALID");
  }
  if (options.packageScan !== "pass") {
    blockers.push(options.packageScan === "missing"
      ? "DIRECT_MEDIA_PROVIDERS_PACKAGE_SCAN_MISSING"
      : "DIRECT_MEDIA_PROVIDERS_PACKAGE_SCAN_INVALID");
  }
  return Object.freeze({
    blockers,
    local_status: blockers.length === 0 ? "LOCAL_PASS" : "LOCAL_FAILED",
    trusted_ci_status: "DEFERRED_NOT_RUN",
  });
}

export async function scanDirectMediaProvidersProductionSources(repositoryRoot) {
  const roots = [
    join(repositoryRoot, "apps", "desktop", "src"),
    join(repositoryRoot, "packages", "provider-adapters", "src"),
  ];
  let files = 0;
  let bytes = 0;
  for (const root of roots) {
    const store = await createProviderCoreEvidenceStore(root);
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
        throw new RangeError("Direct media providers production source scan exceeds bounds");
      }
      assertNoDirectMediaProvidersSourceMaterial(entry.path.slice(repositoryRoot.length + 1), source);
    }
  }
  return "pass";
}

export async function runDirectMediaProvidersAudit(options = {}) {
  const repositoryRoot = resolve(options.repositoryRoot ?? repositoryRootDefault);
  const context = options.executionContext ?? await createProviderCoreExecutionContext({
    repositoryRoot,
    snapshot: captureProviderCoreBootstrapSnapshot(options.runtime ?? process),
  }, options);
  const snapshot = await captureProviderCoreGitSnapshot(context, { untrackedFiles: "all" });
  let evidence = "invalid";
  let packageScan = "invalid";
  if (!snapshot.dirty) {
    evidence = await validateDirectMediaProvidersLocalEvidence({
      candidate: snapshot.candidate,
      evidenceRoot: options.evidenceRoot ?? repositoryRoot,
      now: options.now ?? new Date(),
    });
    packageScan = await scanDirectMediaProvidersProductionSources(repositoryRoot);
  }
  const completed = await captureProviderCoreGitSnapshot(context, { untrackedFiles: "all" });
  const candidateClean = !snapshot.dirty &&
    !completed.dirty &&
    completed.candidate === snapshot.candidate &&
    completed.safeSnapshotId === snapshot.safeSnapshotId;
  const result = auditDirectMediaProviders({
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
      "direct-media-providers",
      snapshot.candidate,
      "local",
    );
    const store = await createProviderCoreEvidenceStore(localRoot, {
      trustedRoot: resolve(options.evidenceRoot ?? repositoryRoot),
    });
    const gate = await readProviderCoreEvidenceRecord(store, "gate.json", parseDirectMediaProvidersGateRecord);
    const completedAt = (options.now ?? (() => new Date()))();
    const timestamp = completedAt instanceof Date
      ? completedAt.toISOString()
      : new Date(completedAt).toISOString();
    await writeProviderCoreEvidenceAtomic(store, "audit.json", {
      candidate: gate.candidate,
      completed_at: timestamp,
      generation_id: gate.generation_id,
      kind: "audit",
      local_status: "LOCAL_PASS",
      safe_snapshot_id: gate.safe_snapshot_id,
      safe_snapshot_sha256: gate.safe_snapshot_sha256,
      schema_version: DIRECT_MEDIA_PROVIDERS_EVIDENCE_SCHEMA_VERSION,
      status: "PASS",
      trusted_ci_status: "DEFERRED_NOT_RUN",
    });
    await writeProviderCoreEvidenceAtomic(store, "generation.json", createDirectMediaProvidersGenerationRecord({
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

import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createM5AEvidenceStore,
  writeM5AEvidenceAtomic,
} from "./m5a/evidence-store.mjs";
import {
  captureM5ABootstrapSnapshot,
  createM5AExecutionContext,
} from "./m5a/execution-context.mjs";
import { captureM5AGitSnapshot } from "./m5a/git-snapshot.mjs";
import {
  parseJsonExact,
  sha256,
} from "./m5a/evidence-schema.mjs";
import {
  M5B_EVIDENCE_SCHEMA_VERSION,
  createM5BGenerationRecord,
  parseM5BCoverageRecord,
  parseM5BGenerationRecord,
  parseM5BRepeatRecord,
} from "./m5b/evidence.mjs";
import { assertNoM5BSourceMaterial } from "./m5b/package-policy.mjs";

const repositoryRootDefault = dirname(dirname(fileURLToPath(import.meta.url)));

async function exactEvidence(path, parser) {
  const bytes = await readFile(path);
  return { bytes, record: parser(parseJsonExact(bytes)) };
}

export async function validateM5BLocalEvidence(options) {
  const localRoot = join(
    resolve(options.evidenceRoot),
    "test-results",
    "m5b",
    options.candidate,
    "local",
  );
  let coverage;
  let generation;
  let repeat;
  try {
    coverage = await exactEvidence(join(localRoot, "coverage.json"), parseM5BCoverageRecord);
    generation = await exactEvidence(join(localRoot, "generation.json"), parseM5BGenerationRecord);
    repeat = await exactEvidence(join(localRoot, "repeat-summary.json"), parseM5BRepeatRecord);
  } catch (error) {
    if (error?.code === "ENOENT") return "missing";
    throw error;
  }
  if (
    coverage.record.candidate !== options.candidate ||
    generation.record.candidate !== options.candidate ||
    repeat.record.candidate !== options.candidate
  ) throw new Error("M5B local evidence candidate binding is invalid");
  if (!["repeat-passed", "audited"].includes(generation.record.status)) {
    throw new Error("M5B local evidence generation is not repeat-passed");
  }
  return "pass";
}

export function auditM5B(options = {}) {
  const blockers = [];
  if (options.candidateClean !== true) blockers.push("M5B_CANDIDATE_DIRTY_OR_CHANGED");
  if (options.evidence !== "pass") {
    blockers.push(options.evidence === "missing"
      ? "M5B_LOCAL_EVIDENCE_MISSING"
      : "M5B_LOCAL_EVIDENCE_INVALID");
  }
  if (options.packageScan !== "pass") {
    blockers.push(options.packageScan === "missing"
      ? "M5B_PACKAGE_SCAN_MISSING"
      : "M5B_PACKAGE_SCAN_INVALID");
  }
  return Object.freeze({
    blockers,
    local_status: blockers.length === 0 ? "LOCAL_PASS" : "LOCAL_FAILED",
    trusted_ci_status: "DEFERRED_NOT_RUN",
  });
}

export async function scanM5BProductionSources(repositoryRoot) {
  const roots = [
    join(repositoryRoot, "apps", "desktop", "src"),
    join(repositoryRoot, "packages", "provider-adapters", "src"),
  ];
  let files = 0;
  let bytes = 0;
  const pending = [...roots];
  while (pending.length > 0) {
    const directory = pending.pop();
    const store = await createM5AEvidenceStore(directory);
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
        throw new RangeError("M5B production source scan exceeds bounds");
      }
      assertNoM5BSourceMaterial(
        entry.path.slice(repositoryRoot.length + 1),
        source,
      );
    }
  }
  return "pass";
}

export async function runM5BAudit(options = {}) {
  const repositoryRoot = resolve(options.repositoryRoot ?? repositoryRootDefault);
  const context = options.executionContext ?? await createM5AExecutionContext({
    repositoryRoot,
    snapshot: captureM5ABootstrapSnapshot(options.runtime ?? process),
  }, options);
  const snapshot = await captureM5AGitSnapshot(context, { untrackedFiles: "all" });
  let evidence = "invalid";
  let packageScan = "invalid";
  if (!snapshot.dirty) {
    evidence = await validateM5BLocalEvidence({
      candidate: snapshot.candidate,
      evidenceRoot: options.evidenceRoot ?? repositoryRoot,
    });
    packageScan = await scanM5BProductionSources(repositoryRoot);
  }
  const completed = await captureM5AGitSnapshot(context, { untrackedFiles: "all" });
  const candidateClean = !snapshot.dirty &&
    !completed.dirty &&
    completed.candidate === snapshot.candidate &&
    completed.safeSnapshotId === snapshot.safeSnapshotId;
  const result = auditM5B({ candidateClean, evidence, packageScan });
  if (result.local_status === "LOCAL_PASS") {
    const localRoot = join(
      resolve(options.evidenceRoot ?? repositoryRoot),
      "test-results",
      "m5b",
      snapshot.candidate,
      "local",
    );
    const store = await createM5AEvidenceStore(localRoot, {
      trustedRoot: resolve(options.evidenceRoot ?? repositoryRoot),
    });
    await writeM5AEvidenceAtomic(store, "audit.json", {
      candidate: snapshot.candidate,
      completed_at: new Date().toISOString(),
      kind: "audit",
      local_status: "LOCAL_PASS",
      schema_version: M5B_EVIDENCE_SCHEMA_VERSION,
      status: "PASS",
      trusted_ci_status: "DEFERRED_NOT_RUN",
    });
    await writeM5AEvidenceAtomic(store, "generation.json", createM5BGenerationRecord({
      candidate: snapshot.candidate,
      status: "audited",
      updatedAt: new Date().toISOString(),
    }));
  }
  console.log(JSON.stringify({ candidate: snapshot.candidate, ...result }, null, 2));
  process.exitCode = result.local_status === "LOCAL_PASS" ? 0 : 1;
  return result;
}

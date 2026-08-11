import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  createPROVIDER_COREEvidenceStore,
  readPROVIDER_COREEvidenceRecord,
  writePROVIDER_COREEvidenceAtomic,
} from "./quality/provider-core/evidence-store.mjs";
import { acquirePROVIDER_CORERepeatClaim } from "./quality/provider-core/repeat-claim.mjs";
import { sha256 } from "./quality/provider-core/evidence-schema.mjs";
import {
  M5B_REPEAT_ATTEMPTS,
  M5B_REPEAT_SCENARIOS,
  M5B_REPEAT_TEST_NAMES,
  createM5BGenerationRecord,
  createM5BRepeatRecord,
  parseM5BRepeatReport,
  parseM5BGenerationRecord,
  parseM5BCoverageRecord,
} from "./m5b/evidence.mjs";
import {
  captureM5BRunnerSnapshot,
  createM5BRunnerContext,
  requireCleanM5BSnapshot,
  runM5BNodeCli,
} from "./m5b/runner.mjs";

const repeatNamePattern = [
  "clones the pinned graph, binds exact parameters and upload results, and submits once",
  "collects a matching HTTP history and materializes only validated bound outputs",
  "deletes only the exact owned pending prompt",
  "submits exactly once and maps transmitted failures or malformed success to non-retryable SUBMISSION_UNKNOWN",
].join("|");

export { M5B_REPEAT_TEST_NAMES };

export function validateM5BRepeatTests(tests) {
  if (!Array.isArray(tests) || tests.length !== M5B_REPEAT_TEST_NAMES.length) {
    throw new Error("M5B repeat must pass all four exact scenarios once");
  }
  for (const expected of M5B_REPEAT_TEST_NAMES) {
    const matches = tests.filter(({ name, status }) =>
      name === expected && status === "passed");
    if (matches.length !== 1) {
      throw new Error("M5B repeat must pass all four exact scenarios once");
    }
  }
  return Object.freeze(tests.map((test) => Object.freeze({ ...test })));
}

export async function runM5BRepeatAttempt(attempt, context, dependencies = {}) {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-m5b-repeat-result-"));
  const outputPath = join(temporaryRoot, "result.json");
  try {
    const audit = await runM5BNodeCli(
      context,
      "vitest",
      "vitest",
      [
        "run",
        "packages/provider-adapters/test/comfyui-workflow.test.ts",
        "packages/provider-adapters/test/runninghub-workflow.test.ts",
        "--testNamePattern",
        repeatNamePattern,
        "--reporter=json",
        `--outputFile=${outputPath}`,
      ],
      { ...dependencies, phase: `repeat-${String(attempt).padStart(2, "0")}` },
    );
    const report = await readFile(outputPath);
    return {
      externalConnections: audit.externalConnections,
      report,
      tests: parseM5BRepeatReport(report),
    };
  } finally {
    await rm(temporaryRoot, { force: true, recursive: true });
  }
}

export async function runM5BRepeat(dependencies = {}) {
  const context = await createM5BRunnerContext(dependencies);
  const initial = requireCleanM5BSnapshot(
    await captureM5BRunnerSnapshot(context, dependencies),
  );
  const evidenceRoot = resolve(dependencies.evidenceRoot ?? context.repositoryRoot);
  const localRoot = join(evidenceRoot, "test-results", "m5b", initial.candidate, "local");
  const store = await createPROVIDER_COREEvidenceStore(localRoot, { trustedRoot: evidenceRoot });
  const coverage = await readPROVIDER_COREEvidenceRecord(store, "coverage.json", parseM5BCoverageRecord);
  const generation = await readPROVIDER_COREEvidenceRecord(
    store,
    "generation.json",
    parseM5BGenerationRecord,
  );
  if (coverage.candidate !== initial.candidate) {
    throw new Error("M5B repeat coverage candidate binding is invalid");
  }
  if (
    generation.candidate !== initial.candidate ||
    generation.status !== "coverage-passed" ||
    generation.generation_id !== coverage.generation_id ||
    generation.safe_snapshot_id !== initial.safeSnapshotId ||
    generation.safe_snapshot_sha256 !== initial.safeSnapshotSha256
  ) throw new Error("M5B repeat generation is not coverage-passed");
  const identity = {
    candidate: initial.candidate,
    generationId: generation.generation_id,
    safeSnapshotId: initial.safeSnapshotId,
    safeSnapshotSha256: initial.safeSnapshotSha256,
  };
  const now = dependencies.now ?? (() => new Date());
  const claim = await (dependencies.acquireClaim ?? acquirePROVIDER_CORERepeatClaim)(localRoot, {
    candidate: initial.candidate,
    generationId: generation.generation_id,
  }, { assertPath: store.assertTrustedPath });
  let failure;
  try {
    await writePROVIDER_COREEvidenceAtomic(store, "generation.json", createM5BGenerationRecord({
      ...identity,
      status: "repeat-running",
      updatedAt: now().toISOString(),
    }));
    const attempts = [];
    for (let attempt = 1; attempt <= M5B_REPEAT_ATTEMPTS; attempt += 1) {
      requireCleanM5BSnapshot(
        await captureM5BRunnerSnapshot(context, dependencies),
        initial,
      );
      const outcome = await (
        dependencies.runAttempt?.(attempt, context) ??
        runM5BRepeatAttempt(attempt, context, dependencies)
      );
      if (outcome.externalConnections !== 0) {
        throw new Error("M5B repeat recorded an external provider connection");
      }
      if (!Buffer.isBuffer(outcome.report)) {
        throw new Error("M5B repeat JSON result is invalid");
      }
      const tests = validateM5BRepeatTests(outcome.tests);
      const reportTests = parseM5BRepeatReport(outcome.report);
      if (JSON.stringify(tests) !== JSON.stringify(reportTests)) {
        throw new Error("M5B repeat machine report and declared tests disagree");
      }
      requireCleanM5BSnapshot(
        await captureM5BRunnerSnapshot(context, dependencies),
        initial,
      );
      const record = Object.freeze({
        attempt,
        external_connections: 0,
        output_path: `attempt-${String(attempt).padStart(2, "0")}-result.json`,
        output_sha256: sha256(outcome.report),
        scenarios: M5B_REPEAT_SCENARIOS,
        status: "PASS",
        tests,
      });
      attempts.push(record);
      await store.writeAtomic(record.output_path, outcome.report);
      await writePROVIDER_COREEvidenceAtomic(
        store,
        `attempt-${String(attempt).padStart(2, "0")}.json`,
        {
          candidate: initial.candidate,
          generation_id: generation.generation_id,
          safe_snapshot_id: initial.safeSnapshotId,
          safe_snapshot_sha256: initial.safeSnapshotSha256,
          ...record,
        },
      );
    }
    const summary = createM5BRepeatRecord({
      ...identity,
      attempts: attempts.map(({ attempt, external_connections, scenarios, status }) => ({
        attempt,
        external_connections,
        scenarios,
        status,
      })),
      completedAt: now().toISOString(),
    });
    await writePROVIDER_COREEvidenceAtomic(store, "repeat-summary.json", summary);
    await writePROVIDER_COREEvidenceAtomic(store, "generation.json", createM5BGenerationRecord({
      ...identity,
      status: "repeat-passed",
      updatedAt: now().toISOString(),
    }));
    return summary;
  } catch (error) {
    failure = error;
    await writePROVIDER_COREEvidenceAtomic(store, "generation.json", createM5BGenerationRecord({
      ...identity,
      status: "failed",
      updatedAt: now().toISOString(),
    }));
    throw error;
  } finally {
    try {
      await claim.release();
    } catch (cleanupError) {
      if (failure === undefined) throw cleanupError;
      throw new AggregateError([failure, cleanupError], "M5B repeat and claim cleanup failed");
    }
  }
}

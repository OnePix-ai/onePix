import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";

import {
  createM5AEvidenceStore,
  readM5AEvidenceRecord,
  writeM5AEvidenceAtomic,
} from "./m5a/evidence-store.mjs";
import { acquireM5ARepeatClaim } from "./m5a/repeat-claim.mjs";
import {
  M5B_REPEAT_ATTEMPTS,
  M5B_REPEAT_SCENARIOS,
  createM5BGenerationRecord,
  createM5BRepeatRecord,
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

async function defaultRunAttempt(attempt, context, dependencies) {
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
      "--reporter=dot",
    ],
    { ...dependencies, phase: `repeat-${String(attempt).padStart(2, "0")}` },
  );
  return { externalConnections: audit.externalConnections };
}

export async function runM5BRepeat(dependencies = {}) {
  const context = await createM5BRunnerContext(dependencies);
  const initial = requireCleanM5BSnapshot(
    await captureM5BRunnerSnapshot(context, dependencies),
  );
  const evidenceRoot = resolve(dependencies.evidenceRoot ?? context.repositoryRoot);
  const localRoot = join(evidenceRoot, "test-results", "m5b", initial.candidate, "local");
  const store = await createM5AEvidenceStore(localRoot, { trustedRoot: evidenceRoot });
  const coverage = await readM5AEvidenceRecord(store, "coverage.json", parseM5BCoverageRecord);
  const generation = await readM5AEvidenceRecord(
    store,
    "generation.json",
    parseM5BGenerationRecord,
  );
  if (coverage.candidate !== initial.candidate) {
    throw new Error("M5B repeat coverage candidate binding is invalid");
  }
  if (
    generation.candidate !== initial.candidate ||
    generation.status !== "coverage-passed"
  ) throw new Error("M5B repeat generation is not coverage-passed");
  const now = dependencies.now ?? (() => new Date());
  const claim = await (dependencies.acquireClaim ?? acquireM5ARepeatClaim)(localRoot, {
    candidate: initial.candidate,
    generationId: `m5a-generation-${randomUUID()}`,
  }, { assertPath: store.assertTrustedPath });
  let failure;
  try {
    await writeM5AEvidenceAtomic(store, "generation.json", createM5BGenerationRecord({
      candidate: initial.candidate,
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
        defaultRunAttempt(attempt, context, dependencies)
      );
      if (outcome.externalConnections !== 0) {
        throw new Error("M5B repeat recorded an external provider connection");
      }
      requireCleanM5BSnapshot(
        await captureM5BRunnerSnapshot(context, dependencies),
        initial,
      );
      const record = Object.freeze({
        attempt,
        external_connections: 0,
        scenarios: M5B_REPEAT_SCENARIOS,
        status: "PASS",
      });
      attempts.push(record);
      await writeM5AEvidenceAtomic(
        store,
        `attempt-${String(attempt).padStart(2, "0")}.json`,
        { candidate: initial.candidate, ...record },
      );
    }
    const summary = createM5BRepeatRecord({
      attempts,
      candidate: initial.candidate,
      completedAt: now().toISOString(),
    });
    await writeM5AEvidenceAtomic(store, "repeat-summary.json", summary);
    await writeM5AEvidenceAtomic(store, "generation.json", createM5BGenerationRecord({
      candidate: initial.candidate,
      status: "repeat-passed",
      updatedAt: now().toISOString(),
    }));
    return summary;
  } catch (error) {
    failure = error;
    await writeM5AEvidenceAtomic(store, "generation.json", createM5BGenerationRecord({
      candidate: initial.candidate,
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

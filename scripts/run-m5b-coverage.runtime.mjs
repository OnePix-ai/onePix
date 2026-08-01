import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  resetM5AEvidenceRoot,
  writeM5AEvidenceAtomic,
} from "./m5a/evidence-store.mjs";
import {
  createM5BCoverageRecord,
  createM5BGenerationRecord,
} from "./m5b/evidence.mjs";
import {
  captureM5BRunnerSnapshot,
  createM5BRunnerContext,
  requireCleanM5BSnapshot,
  runM5BNodeCli,
} from "./m5b/runner.mjs";

export const M5B_COVERAGE_ARGS = Object.freeze([
  "run",
  "--config",
  "vitest.m5b-coverage.config.ts",
]);

export async function runM5BCoverage(dependencies = {}) {
  const context = await createM5BRunnerContext(dependencies);
  const initial = requireCleanM5BSnapshot(
    await captureM5BRunnerSnapshot(context, dependencies),
  );
  const evidenceRoot = resolve(dependencies.evidenceRoot ?? context.repositoryRoot);
  const localRoot = join(evidenceRoot, "test-results", "m5b", initial.candidate, "local");
  const store = await resetM5AEvidenceRoot(localRoot, evidenceRoot);
  const audit = await runM5BNodeCli(
    context,
    "vitest",
    "vitest",
    M5B_COVERAGE_ARGS,
    { ...dependencies, phase: "coverage" },
  );
  requireCleanM5BSnapshot(
    await captureM5BRunnerSnapshot(context, dependencies),
    initial,
  );
  const summary = JSON.parse(await readFile(
    join(context.repositoryRoot, "coverage", "m5b", "coverage-summary.json"),
    "utf8",
  ));
  const record = createM5BCoverageRecord({
    branches: summary.total?.branches?.pct,
    candidate: initial.candidate,
    completedAt: (dependencies.now ?? (() => new Date()))().toISOString(),
    externalConnections: audit.externalConnections,
    lines: summary.total?.lines?.pct,
  });
  await writeM5AEvidenceAtomic(store, "coverage.json", record);
  await writeM5AEvidenceAtomic(store, "generation.json", createM5BGenerationRecord({
    candidate: initial.candidate,
    status: "coverage-passed",
    updatedAt: record.completed_at,
  }));
  return record;
}

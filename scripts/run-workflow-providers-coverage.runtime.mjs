import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  resetProviderCoreEvidenceRoot,
  writeProviderCoreEvidenceAtomic,
} from "./quality/provider-core/evidence-store.mjs";
import {
  createWorkflowProvidersCoverageRecord,
  createWorkflowProvidersGenerationRecord,
} from "./quality/workflow-providers/evidence.mjs";
import {
  captureWorkflowProvidersRunnerSnapshot,
  createWorkflowProvidersRunnerContext,
  requireCleanWorkflowProvidersSnapshot,
  runWorkflowProvidersNodeCli,
} from "./quality/workflow-providers/runner.mjs";

export const WORKFLOW_PROVIDERS_COVERAGE_ARGS = Object.freeze([
  "run",
  "--config",
  "vitest.workflow-providers.coverage.config.ts",
]);

export async function runWorkflowProvidersCoverage(dependencies = {}) {
  const context = await createWorkflowProvidersRunnerContext(dependencies);
  const initial = requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
  );
  const evidenceRoot = resolve(dependencies.evidenceRoot ?? context.repositoryRoot);
  const localRoot = join(evidenceRoot, "test-results", "workflow-providers", initial.candidate, "local");
  const store = await resetProviderCoreEvidenceRoot(localRoot, evidenceRoot);
  const generationId = dependencies.generationId ?? `provider-core-generation-${randomUUID()}`;
  const identity = {
    candidate: initial.candidate,
    generationId,
    safeSnapshotId: initial.safeSnapshotId,
    safeSnapshotSha256: initial.safeSnapshotSha256,
  };
  const audit = await runWorkflowProvidersNodeCli(
    context,
    "vitest",
    "vitest",
    WORKFLOW_PROVIDERS_COVERAGE_ARGS,
    { ...dependencies, phase: "coverage" },
  );
  requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
    initial,
  );
  const summary = JSON.parse(await readFile(
    join(context.repositoryRoot, "coverage", "workflow-providers", "coverage-summary.json"),
    "utf8",
  ));
  const record = createWorkflowProvidersCoverageRecord({
    ...identity,
    branches: summary.total?.branches?.pct,
    completedAt: (dependencies.now ?? (() => new Date()))().toISOString(),
    externalConnections: audit.externalConnections,
    lines: summary.total?.lines?.pct,
  });
  await writeProviderCoreEvidenceAtomic(store, "coverage.json", record);
  await writeProviderCoreEvidenceAtomic(store, "generation.json", createWorkflowProvidersGenerationRecord({
    ...identity,
    status: "coverage-passed",
    updatedAt: record.completed_at,
  }));
  return record;
}

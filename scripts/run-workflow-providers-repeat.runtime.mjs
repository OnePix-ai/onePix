import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  createProviderCoreEvidenceStore,
  readProviderCoreEvidenceRecord,
  writeProviderCoreEvidenceAtomic,
} from "./quality/provider-core/evidence-store.mjs";
import { acquireProviderCoreRepeatClaim } from "./quality/provider-core/repeat-claim.mjs";
import { sha256 } from "./quality/provider-core/evidence-schema.mjs";
import {
  WORKFLOW_PROVIDERS_REPEAT_ATTEMPTS,
  WORKFLOW_PROVIDERS_REPEAT_SCENARIOS,
  WORKFLOW_PROVIDERS_REPEAT_TEST_NAMES,
  createWorkflowProvidersGenerationRecord,
  createWorkflowProvidersRepeatRecord,
  parseWorkflowProvidersRepeatReport,
  parseWorkflowProvidersGenerationRecord,
  parseWorkflowProvidersCoverageRecord,
} from "./quality/workflow-providers/evidence.mjs";
import {
  captureWorkflowProvidersRunnerSnapshot,
  createWorkflowProvidersRunnerContext,
  requireCleanWorkflowProvidersSnapshot,
  runWorkflowProvidersNodeCli,
} from "./quality/workflow-providers/runner.mjs";

const repeatNamePattern = [
  "clones the pinned graph, binds exact parameters and upload results, and submits once",
  "collects a matching HTTP history and materializes only validated bound outputs",
  "deletes only the exact owned pending prompt",
  "submits exactly once and maps transmitted failures or malformed success to non-retryable SUBMISSION_UNKNOWN",
].join("|");

export { WORKFLOW_PROVIDERS_REPEAT_TEST_NAMES };

export function validateWorkflowProvidersRepeatTests(tests) {
  if (!Array.isArray(tests) || tests.length !== WORKFLOW_PROVIDERS_REPEAT_TEST_NAMES.length) {
    throw new Error("Workflow providers repeat must pass all four exact scenarios once");
  }
  for (const expected of WORKFLOW_PROVIDERS_REPEAT_TEST_NAMES) {
    const matches = tests.filter(({ name, status }) =>
      name === expected && status === "passed");
    if (matches.length !== 1) {
      throw new Error("Workflow providers repeat must pass all four exact scenarios once");
    }
  }
  return Object.freeze(tests.map((test) => Object.freeze({ ...test })));
}

export async function runWorkflowProvidersRepeatAttempt(attempt, context, dependencies = {}) {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-workflow-providers-repeat-result-"));
  const outputPath = join(temporaryRoot, "result.json");
  try {
    const audit = await runWorkflowProvidersNodeCli(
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
      tests: parseWorkflowProvidersRepeatReport(report),
    };
  } finally {
    await rm(temporaryRoot, { force: true, recursive: true });
  }
}

export async function runWorkflowProvidersRepeat(dependencies = {}) {
  const context = await createWorkflowProvidersRunnerContext(dependencies);
  const initial = requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
  );
  const evidenceRoot = resolve(dependencies.evidenceRoot ?? context.repositoryRoot);
  const localRoot = join(evidenceRoot, "test-results", "workflow-providers", initial.candidate, "local");
  const store = await createProviderCoreEvidenceStore(localRoot, { trustedRoot: evidenceRoot });
  const coverage = await readProviderCoreEvidenceRecord(store, "coverage.json", parseWorkflowProvidersCoverageRecord);
  const generation = await readProviderCoreEvidenceRecord(
    store,
    "generation.json",
    parseWorkflowProvidersGenerationRecord,
  );
  if (coverage.candidate !== initial.candidate) {
    throw new Error("Workflow providers repeat coverage candidate binding is invalid");
  }
  if (
    generation.candidate !== initial.candidate ||
    generation.status !== "coverage-passed" ||
    generation.generation_id !== coverage.generation_id ||
    generation.safe_snapshot_id !== initial.safeSnapshotId ||
    generation.safe_snapshot_sha256 !== initial.safeSnapshotSha256
  ) throw new Error("Workflow providers repeat generation is not coverage-passed");
  const identity = {
    candidate: initial.candidate,
    generationId: generation.generation_id,
    safeSnapshotId: initial.safeSnapshotId,
    safeSnapshotSha256: initial.safeSnapshotSha256,
  };
  const now = dependencies.now ?? (() => new Date());
  const claim = await (dependencies.acquireClaim ?? acquireProviderCoreRepeatClaim)(localRoot, {
    candidate: initial.candidate,
    generationId: generation.generation_id,
  }, { assertPath: store.assertTrustedPath });
  let failure;
  try {
    await writeProviderCoreEvidenceAtomic(store, "generation.json", createWorkflowProvidersGenerationRecord({
      ...identity,
      status: "repeat-running",
      updatedAt: now().toISOString(),
    }));
    const attempts = [];
    for (let attempt = 1; attempt <= WORKFLOW_PROVIDERS_REPEAT_ATTEMPTS; attempt += 1) {
      requireCleanWorkflowProvidersSnapshot(
        await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
        initial,
      );
      const outcome = await (
        dependencies.runAttempt?.(attempt, context) ??
        runWorkflowProvidersRepeatAttempt(attempt, context, dependencies)
      );
      if (outcome.externalConnections !== 0) {
        throw new Error("Workflow providers repeat recorded an external provider connection");
      }
      if (!Buffer.isBuffer(outcome.report)) {
        throw new Error("Workflow providers repeat JSON result is invalid");
      }
      const tests = validateWorkflowProvidersRepeatTests(outcome.tests);
      const reportTests = parseWorkflowProvidersRepeatReport(outcome.report);
      if (JSON.stringify(tests) !== JSON.stringify(reportTests)) {
        throw new Error("Workflow providers repeat machine report and declared tests disagree");
      }
      requireCleanWorkflowProvidersSnapshot(
        await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
        initial,
      );
      const record = Object.freeze({
        attempt,
        external_connections: 0,
        output_path: `attempt-${String(attempt).padStart(2, "0")}-result.json`,
        output_sha256: sha256(outcome.report),
        scenarios: WORKFLOW_PROVIDERS_REPEAT_SCENARIOS,
        status: "PASS",
        tests,
      });
      attempts.push(record);
      await store.writeAtomic(record.output_path, outcome.report);
      await writeProviderCoreEvidenceAtomic(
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
    const summary = createWorkflowProvidersRepeatRecord({
      ...identity,
      attempts: attempts.map(({ attempt, external_connections, scenarios, status }) => ({
        attempt,
        external_connections,
        scenarios,
        status,
      })),
      completedAt: now().toISOString(),
    });
    await writeProviderCoreEvidenceAtomic(store, "repeat-summary.json", summary);
    await writeProviderCoreEvidenceAtomic(store, "generation.json", createWorkflowProvidersGenerationRecord({
      ...identity,
      status: "repeat-passed",
      updatedAt: now().toISOString(),
    }));
    return summary;
  } catch (error) {
    failure = error;
    await writeProviderCoreEvidenceAtomic(store, "generation.json", createWorkflowProvidersGenerationRecord({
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
      throw new AggregateError([failure, cleanupError], "Workflow providers repeat and claim cleanup failed");
    }
  }
}

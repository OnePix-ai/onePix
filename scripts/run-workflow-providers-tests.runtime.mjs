import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  captureWorkflowProvidersRunnerSnapshot,
  createWorkflowProvidersRunnerContext,
  requireCleanWorkflowProvidersSnapshot,
  runWorkflowProvidersBoundedNodeCli,
  runWorkflowProvidersNodeCli,
} from "./quality/workflow-providers/runner.mjs";
import { runWorkflowProvidersCoverage } from "./run-workflow-providers-coverage.runtime.mjs";
import { runWorkflowProvidersRepeat, runWorkflowProvidersRepeatAttempt } from "./run-workflow-providers-repeat.runtime.mjs";
import {
  createProviderCoreEvidenceStore,
  resetProviderCoreEvidenceRoot,
  writeProviderCoreEvidenceAtomic,
} from "./quality/provider-core/evidence-store.mjs";
import { acquireProviderCoreRepeatClaim } from "./quality/provider-core/repeat-claim.mjs";
import { PROVIDER_CORE_LOCAL_TRUST_SCOPE, canonicalJson, sha256 } from "./quality/provider-core/evidence-schema.mjs";
import {
  WORKFLOW_PROVIDERS_EVIDENCE_SCHEMA_VERSION,
  WORKFLOW_PROVIDERS_GATE_PHASES,
  WORKFLOW_PROVIDERS_REPEAT_SCENARIOS,
  createWorkflowProvidersCoverageRecord,
  createWorkflowProvidersGenerationRecord,
  createWorkflowProvidersRepeatRecord,
  parseWorkflowProvidersRepeatReport,
} from "./quality/workflow-providers/evidence.mjs";
import { validateWorkflowProvidersRepeatTests } from "./run-workflow-providers-repeat.runtime.mjs";
import { resolveProviderCorePackageBootstrapPolicy } from "./verify-package.mjs";
import {
  auditWorkflowProviders,
  scanWorkflowProvidersProductionSources,
  validateWorkflowProvidersLocalEvidence,
} from "./quality/workflow-providers/audit.runtime.mjs";

export const WORKFLOW_PROVIDERS_TESTS = Object.freeze([
  "packages/model-ports/test/provider-contracts.test.ts",
  "packages/provider-adapters/test/workflow-bundle.test.ts",
  "packages/provider-adapters/test/workflow-runtime.test.ts",
  "packages/provider-adapters/test/comfyui-workflow.test.ts",
  "packages/provider-adapters/test/runninghub-workflow.test.ts",
  "packages/provider-adapters/test/runninghub-policy.test.ts",
  "packages/provider-adapters/test/registry.test.ts",
  "packages/testing/test/provider-fixture.test.ts",
  "apps/desktop/test/workflow-catalog-filesystem.test.ts",
  "apps/desktop/test/provider-workflow-host.test.ts",
  "apps/desktop/test/provider-settings-service.test.ts",
  "apps/desktop/test/provider-configuration-coordinator.test.ts",
  "apps/desktop/test/utility-provider-host.test.ts",
  "apps/desktop/test/standard-services.test.ts",
  "apps/desktop/test/ipc-handlers.test.ts",
  "apps/desktop/test/preload-api.test.ts",
  "apps/desktop/test/renderer-app.test.tsx",
  "tests/contract/workflow-providers-boundaries.contract.test.ts",
  "tests/contract/workflow-providers-package.contract.test.ts",
  "tests/contract/workflow-providers-audit.test.ts",
  "tests/smoke/workflow-providers.smoke.spec.ts",
]);

export const WORKFLOW_PROVIDERS_PHASE_DEADLINE_MS = Object.freeze({
  "check": 900_000,
  "coverage": 300_000,
  "desktop-build": 300_000,
  "e2e": 180_000,
  "focused-tests": 300_000,
  "package-native-smoke": 900_000,
  "repeat": 180_000,
  "workflow-checks": 60_000,
});

function createWorkflowProvidersPhaseBudget(phase, dependencies) {
  const clock = dependencies.phaseClock ?? Date.now;
  const durationMs = WORKFLOW_PROVIDERS_PHASE_DEADLINE_MS[phase];
  const startedAt = clock();
  if (
    !Number.isSafeInteger(durationMs) ||
    durationMs < 1 ||
    !Number.isFinite(startedAt)
  ) throw new TypeError(`Workflow providers ${phase} phase deadline is invalid`);
  const deadlineAt = startedAt + durationMs;
  const deadlineError = () =>
    new Error(`Workflow providers ${phase} phase deadline exceeded`);
  const remaining = () => {
    const value = Math.ceil(deadlineAt - clock());
    if (!Number.isSafeInteger(value) || value < 1) throw deadlineError();
    return value;
  };
  const run = (operation) => new Promise((resolveRun, rejectRun) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      rejectRun(deadlineError());
    }, remaining());
    Promise.resolve()
      .then(operation)
      .then(
        (value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolveRun(value);
        },
        (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          rejectRun(error);
        },
      );
  });
  return Object.freeze({ remaining, run });
}

export async function verifyWorkflowProviderArtifacts(repositoryRoot) {
  await import("./register-typescript-relative-loader.mjs");
  const [{ verifyCommittedImport }, { verifyCompiledWorkflows }] = await Promise.all([
    import("./import-workflows.mjs"),
    import("./compile-workflows.mjs"),
  ]);
  const workflowsRoot = join(repositoryRoot, "resources", "workflows");
  const sourceEntries = await verifyCommittedImport({
    inventoryPath: join(
      repositoryRoot,
      "tests",
      "fixtures",
      "compatibility",
      "workflows",
      "expected-inventory.json",
    ),
    sourceRoot: join(workflowsRoot, "source"),
    workflowsRoot,
  });
  const catalogEntries = await verifyCompiledWorkflows({ repositoryRoot });
  return Object.freeze({
    catalogEntries: catalogEntries.length,
    sourceEntries: sourceEntries.length,
  });
}

function gateIdentity(snapshot, generationId) {
  return Object.freeze({
    candidate: snapshot.candidate,
    generation_id: generationId,
    safe_snapshot_id: snapshot.safeSnapshotId,
    safe_snapshot_sha256: snapshot.safeSnapshotSha256,
  });
}

function constructorIdentity(identity) {
  return {
    candidate: identity.candidate,
    generationId: identity.generation_id,
    safeSnapshotId: identity.safe_snapshot_id,
    safeSnapshotSha256: identity.safe_snapshot_sha256,
  };
}

function attemptResult(attempt, outcome, identity) {
  if (
    !Number.isSafeInteger(attempt.attempt) ||
    attempt.attempt < 1 ||
    attempt.attempt > 20 ||
    attempt.externalConnections !== 0 ||
    !Buffer.isBuffer(attempt.report)
  ) throw new Error("Workflow providers repeat attempt result is invalid");
  const tests = validateWorkflowProvidersRepeatTests(attempt.tests);
  const reportTests = parseWorkflowProvidersRepeatReport(attempt.report);
  if (JSON.stringify(tests) !== JSON.stringify(reportTests)) {
    throw new Error("Workflow providers repeat machine report and declared tests disagree");
  }
  return Object.freeze({
    ...identity,
    attempt: attempt.attempt,
    external_connections: 0,
    output_sha256: sha256(attempt.report),
    scenarios: WORKFLOW_PROVIDERS_REPEAT_SCENARIOS,
    status: "PASS",
    tests,
    ...outcome,
  });
}

function phaseEvidenceDetails(phase, details) {
  if (phase === "workflow-checks") {
    return {
      catalog_entries: details?.catalogEntries,
      source_entries: details?.sourceEntries,
    };
  }
  if (phase === "coverage") {
    return { branches: details?.branches, lines: details?.lines };
  }
  if (phase === "repeat") {
    return { attempts: details?.attempts?.length };
  }
  return {};
}

function childOutput(run) {
  return Buffer.concat([
    Buffer.isBuffer(run?.result?.stdout) ? run.result.stdout : Buffer.alloc(0),
    Buffer.isBuffer(run?.result?.stderr) ? run.result.stderr : Buffer.alloc(0),
  ]);
}

function combineRuns(runs) {
  const measured = runs.every(({ externalConnections }) =>
    Number.isSafeInteger(externalConnections));
  return {
    externalConnections: measured
      ? runs.reduce((total, run) => total + run.externalConnections, 0)
      : null,
    output: Buffer.concat(runs.map(childOutput)),
  };
}

async function runNodeScript(context, script, args, options = {}) {
  return runWorkflowProvidersNodeCli(context, "node", "node", args, {
    ...options,
    nodeCliInvocation: () => ({
      args: [resolve(context.repositoryRoot, script), ...args],
      executable: context.nodeExecutable,
    }),
  });
}

function packageSmokeExecutable(context) {
  if (context.platform === "win32") {
    return join(context.repositoryRoot, "release", "win-unpacked", "onePix.exe");
  }
  return join(
    context.repositoryRoot,
    "release",
    context.architecture === "arm64" ? "mac-arm64" : "mac",
    "onePix.app",
    "Contents",
    "MacOS",
    "onePix",
  );
}

function packageBootstrapPolicy(context, args) {
  return resolveProviderCorePackageBootstrapPolicy(
    [
      context.nodeExecutable,
      resolve(context.repositoryRoot, "scripts", "verify-package.mjs"),
      ...args,
    ],
    context.platform,
    context.architecture,
  );
}

async function defaultRunWorkflowProvidersPhase(phase, session, dependencies, budget) {
  const { context } = session;
  if (phase === "check") {
    const runLocalNodeCli = dependencies.runLocalNodeCli ?? runWorkflowProvidersBoundedNodeCli;
    const typecheck = await runLocalNodeCli(context, "typescript", "tsc", [
      "-p",
      "tsconfig.json",
      "--noEmit",
      "--pretty",
      "false",
    ], { ...dependencies, phase: "check-typecheck", timeoutMs: budget.remaining() });
    const tests = await runLocalNodeCli(context, "vitest", "vitest", ["run"], {
      ...dependencies,
      phase: "check-tests",
      timeoutMs: budget.remaining(),
    });
    return { ...combineRuns([typecheck, tests]), details: {} };
  }
  if (phase === "workflow-checks") {
    const details = await (
      dependencies.verifyWorkflowArtifacts ?? verifyWorkflowProviderArtifacts
    )(context.repositoryRoot);
    return {
      details,
      externalConnections: 0,
      output: Buffer.from(`${canonicalJson(details)}\n`),
    };
  }
  if (phase === "focused-tests") {
    const run = await runWorkflowProvidersNodeCli(context, "vitest", "vitest", [
      "run",
      ...WORKFLOW_PROVIDERS_TESTS,
    ], { ...dependencies, phase, timeoutMs: budget.remaining() });
    return { ...combineRuns([run]), details: {} };
  }
  if (phase === "coverage") {
    const run = await runWorkflowProvidersNodeCli(context, "vitest", "vitest", [
      "run",
      "--config",
      "vitest.workflow-providers.coverage.config.ts",
    ], { ...dependencies, phase, timeoutMs: budget.remaining() });
    const summary = JSON.parse(await readFile(
      join(context.repositoryRoot, "coverage", "workflow-providers", "coverage-summary.json"),
      "utf8",
    ));
    return {
      ...combineRuns([run]),
      details: {
        branches: summary.total?.branches?.pct,
        lines: summary.total?.lines?.pct,
      },
    };
  }
  if (phase === "repeat") {
    const attempts = [];
    for (let attempt = 1; attempt <= 20; attempt += 1) {
      attempts.push(await (
        dependencies.runRepeatAttempt ?? runWorkflowProvidersRepeatAttempt
      )(attempt, context, {
        ...dependencies,
        timeoutMs: budget.remaining(),
      }));
    }
    return {
      details: { attempts: attempts.map((attempt, index) => ({
        attempt: index + 1,
        ...attempt,
      })) },
      externalConnections: attempts.reduce(
        (total, attempt) => total + attempt.externalConnections,
        0,
      ),
      output: Buffer.from(`${canonicalJson(attempts.map((attempt, index) => ({
        attempt: index + 1,
        output_sha256: sha256(attempt.report),
      })))}\n`),
    };
  }
  if (phase === "e2e") {
    const run = await runWorkflowProvidersNodeCli(
      context,
      "@playwright/test",
      "playwright",
      ["test", "tests/e2e/provider-settings.electron.spec.ts"],
      { ...dependencies, phase, timeoutMs: budget.remaining() },
    );
    return { ...combineRuns([run]), details: {} };
  }
  if (phase === "desktop-build") {
    const run = await runWorkflowProvidersNodeCli(context, "electron-vite", "electron-vite", [
      "build",
    ], {
      ...dependencies,
      cwd: join(context.repositoryRoot, "apps", "desktop"),
      phase,
      timeoutMs: budget.remaining(),
    });
    return { ...combineRuns([run]), details: {} };
  }
  if (phase === "package-native-smoke") {
    const packaged = await runWorkflowProvidersNodeCli(
      context,
      "electron-builder",
      "electron-builder",
      ["--config", "../../electron-builder.yml", "--publish", "never", "--dir"],
      {
        ...dependencies,
        cwd: join(context.repositoryRoot, "apps", "desktop"),
        phase: "package-build",
        timeoutMs: budget.remaining(),
      },
    );
    const verifyPolicy = packageBootstrapPolicy(context, ["release"]);
    const verified = await runNodeScript(context, "scripts/verify-package.mjs", [
      "release",
    ], {
      ...dependencies,
      mediaRuntimeExecutables: verifyPolicy.mediaRuntimeExecutables,
      phase: "package-verify",
      timeoutMs: budget.remaining(),
    });
    const smokePolicy = packageBootstrapPolicy(context, ["--smoke", "release"]);
    const expectedSmokeExecutable = packageSmokeExecutable(context);
    if (smokePolicy.packageSmokeExecutable !== expectedSmokeExecutable) {
      throw new Error("Workflow providers package smoke executable policy is invalid");
    }
    const smoked = await runNodeScript(context, "scripts/verify-package.mjs", [
      "--smoke",
      "release",
    ], {
      ...dependencies,
      mediaRuntimeExecutables: smokePolicy.mediaRuntimeExecutables,
      packageSmokeExecutable: expectedSmokeExecutable,
      phase: "package-smoke",
      timeoutMs: budget.remaining(),
    });
    return { ...combineRuns([packaged, verified, smoked]), details: {} };
  }
  throw new TypeError(`Unknown Workflow providers gate phase: ${phase}`);
}

export async function runWorkflowProvidersPhase(phase, session, dependencies = {}) {
  const budget = createWorkflowProvidersPhaseBudget(phase, dependencies);
  if (phase === "workflow-checks") {
    return budget.run(() =>
      defaultRunWorkflowProvidersPhase(phase, session, dependencies, budget));
  }
  const outcome = await defaultRunWorkflowProvidersPhase(
    phase,
    session,
    dependencies,
    budget,
  );
  budget.remaining();
  return outcome;
}

export async function runWorkflowProvidersGate(dependencies = {}) {
  const context = await createWorkflowProvidersRunnerContext(dependencies);
  const initial = requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
  );
  const generationId = dependencies.generationId ??
    `provider-core-generation-${randomUUID()}`;
  const identity = gateIdentity(initial, generationId);
  const evidenceRoot = dependencies.evidenceRoot ?? context.repositoryRoot;
  const candidateRoot = join(
    evidenceRoot,
    "test-results",
    "workflow-providers",
    initial.candidate,
  );
  const localRoot = join(candidateRoot, "local");
  const claimRoot = join(candidateRoot, "claim");
  await mkdir(claimRoot, { mode: 0o700, recursive: true });
  const claimStore = await createProviderCoreEvidenceStore(claimRoot, {
    trustedRoot: evidenceRoot,
  });
  const claim = await (dependencies.acquireClaim ?? acquireProviderCoreRepeatClaim)(
    claimRoot,
    { candidate: initial.candidate, generationId },
    { assertPath: claimStore.assertTrustedPath },
  );
  const now = dependencies.now ?? (() => new Date());
  let failure;
  try {
    const store = await resetProviderCoreEvidenceRoot(localRoot, evidenceRoot);
    const startedAt = now().toISOString();
    await writeProviderCoreEvidenceAtomic(store, "generation.json", createWorkflowProvidersGenerationRecord({
      ...constructorIdentity(identity),
      status: "gate-running",
      updatedAt: startedAt,
    }));
    const phaseRecords = [];
    let coverageRecord;
    let repeatRecord;
    for (const [index, phase] of WORKFLOW_PROVIDERS_GATE_PHASES.entries()) {
      requireCleanWorkflowProvidersSnapshot(
        await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
        initial,
      );
      const phaseStartedAt = now().toISOString();
      const outcome = await (dependencies.runPhase ?? runWorkflowProvidersPhase)(phase, {
        context,
        identity,
        localRoot,
        store,
      }, dependencies);
      const expectedExternalConnections = phase === "check" ? null : 0;
      if (
        outcome?.externalConnections !== expectedExternalConnections ||
        !Buffer.isBuffer(outcome?.output)
      ) throw new Error(`Workflow providers gate phase is invalid: ${phase}`);
      const phaseCompletedAt = now().toISOString();
      const number = String(index + 1).padStart(2, "0");
      const logName = `phase-${number}.log`;
      await store.writeAtomic(logName, outcome.output);
      const record = Object.freeze({
        ...identity,
        completed_at: phaseCompletedAt,
        details: phaseEvidenceDetails(phase, outcome.details),
        external_connections: expectedExternalConnections,
        index: index + 1,
        kind: "phase",
        name: phase,
        output_path: logName,
        output_sha256: sha256(outcome.output),
        schema_version: WORKFLOW_PROVIDERS_EVIDENCE_SCHEMA_VERSION,
        started_at: phaseStartedAt,
        status: "PASS",
        trust_scope: PROVIDER_CORE_LOCAL_TRUST_SCOPE,
      });
      await writeProviderCoreEvidenceAtomic(store, `phase-${number}.json`, record);
      phaseRecords.push(record);
      if (phase === "coverage") {
        coverageRecord = createWorkflowProvidersCoverageRecord({
          ...constructorIdentity(identity),
          branches: outcome.details?.branches,
          completedAt: phaseCompletedAt,
          externalConnections: 0,
          lines: outcome.details?.lines,
        });
        await writeProviderCoreEvidenceAtomic(store, "coverage.json", coverageRecord);
      }
      if (phase === "repeat") {
        if (!Array.isArray(outcome.details?.attempts) || outcome.details.attempts.length !== 20) {
          throw new Error("Workflow providers repeat requires exactly 20 machine results");
        }
        const attempts = [];
        for (const [attemptIndex, rawAttempt] of outcome.details.attempts.entries()) {
          const result = attemptResult(rawAttempt, {}, identity);
          if (result.attempt !== attemptIndex + 1) {
            throw new Error("Workflow providers repeat attempt order is invalid");
          }
          const attemptNumber = String(result.attempt).padStart(2, "0");
          const resultName = `attempt-${attemptNumber}-result.json`;
          await store.writeAtomic(resultName, rawAttempt.report);
          await writeProviderCoreEvidenceAtomic(store, `attempt-${attemptNumber}.json`, {
            ...result,
            output_path: resultName,
          });
          attempts.push({
            attempt: result.attempt,
            external_connections: 0,
            scenarios: WORKFLOW_PROVIDERS_REPEAT_SCENARIOS,
            status: "PASS",
          });
        }
        repeatRecord = createWorkflowProvidersRepeatRecord({
          ...constructorIdentity(identity),
          attempts,
          completedAt: phaseCompletedAt,
        });
        await writeProviderCoreEvidenceAtomic(store, "repeat-summary.json", repeatRecord);
      }
      requireCleanWorkflowProvidersSnapshot(
        await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
        initial,
      );
    }
    if (coverageRecord === undefined || repeatRecord === undefined) {
      throw new Error("Workflow providers full gate evidence is incomplete");
    }
    const completedAt = now().toISOString();
    await writeProviderCoreEvidenceAtomic(store, "gate.json", {
      ...identity,
      completed_at: completedAt,
      kind: "gate",
      phases: phaseRecords.map((record, index) => ({
        path: `phase-${String(index + 1).padStart(2, "0")}.json`,
        sha256: sha256(Buffer.from(`${canonicalJson(record)}\n`)),
      })),
      schema_version: WORKFLOW_PROVIDERS_EVIDENCE_SCHEMA_VERSION,
      started_at: startedAt,
      status: "PASS",
      trust_scope: PROVIDER_CORE_LOCAL_TRUST_SCOPE,
    });
    await writeProviderCoreEvidenceAtomic(store, "generation.json", createWorkflowProvidersGenerationRecord({
      ...constructorIdentity(identity),
      status: "gate-passed",
      updatedAt: completedAt,
    }));
    const evidence = await validateWorkflowProvidersLocalEvidence({
      candidate: initial.candidate,
      evidenceRoot,
    });
    const packageScan = await (
      dependencies.scanProduction ?? scanWorkflowProvidersProductionSources
    )(context.repositoryRoot);
    requireCleanWorkflowProvidersSnapshot(
      await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
      initial,
    );
    const audit = auditWorkflowProviders({
      candidateClean: true,
      evidence,
      packageScan,
    });
    if (audit.local_status !== "LOCAL_PASS") {
      throw new Error("Workflow providers full local gate audit failed");
    }
    await writeProviderCoreEvidenceAtomic(store, "audit.json", {
      ...identity,
      completed_at: now().toISOString(),
      kind: "audit",
      local_status: audit.local_status,
      schema_version: WORKFLOW_PROVIDERS_EVIDENCE_SCHEMA_VERSION,
      status: "PASS",
      trusted_ci_status: audit.trusted_ci_status,
    });
    await writeProviderCoreEvidenceAtomic(store, "generation.json", createWorkflowProvidersGenerationRecord({
      ...constructorIdentity(identity),
      status: "audited",
      updatedAt: now().toISOString(),
    }));
    return audit;
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      await claim.release();
    } catch (cleanupError) {
      if (failure === undefined) throw cleanupError;
      throw new AggregateError([failure, cleanupError], "Workflow providers gate and claim cleanup failed");
    }
  }
}

export async function runWorkflowProvidersTests(dependencies = {}) {
  const context = await createWorkflowProvidersRunnerContext(dependencies);
  const initial = requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
  );
  await (dependencies.verifyWorkflows ?? verifyWorkflowProviderArtifacts)(
    context.repositoryRoot,
  );
  await runWorkflowProvidersNodeCli(context, "vitest", "vitest", ["run", ...WORKFLOW_PROVIDERS_TESTS], {
    ...dependencies,
    phase: "test",
  });
  await (dependencies.runCoverage ?? runWorkflowProvidersCoverage)({
    ...dependencies,
    executionContext: context,
  });
  await (dependencies.runRepeat ?? runWorkflowProvidersRepeat)({
    ...dependencies,
    executionContext: context,
  });
  await runWorkflowProvidersNodeCli(
    context,
    "@playwright/test",
    "playwright",
    ["test", "tests/e2e/provider-settings.electron.spec.ts"],
    { ...dependencies, phase: "e2e" },
  );
  requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
    initial,
  );
  return 0;
}

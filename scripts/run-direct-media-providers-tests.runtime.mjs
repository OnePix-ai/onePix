import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  createProviderCoreEvidenceStore,
  resetProviderCoreEvidenceRoot,
  writeProviderCoreEvidenceAtomic,
} from "./quality/provider-core/evidence-store.mjs";
import { acquireProviderCoreRepeatClaim } from "./quality/provider-core/repeat-claim.mjs";
import { PROVIDER_CORE_LOCAL_TRUST_SCOPE, canonicalJson, sha256 } from "./quality/provider-core/evidence-schema.mjs";
import {
  captureWorkflowProvidersRunnerSnapshot,
  createWorkflowProvidersRunnerContext,
  requireCleanWorkflowProvidersSnapshot,
  runWorkflowProvidersBoundedNodeCli,
  runWorkflowProvidersNodeCli,
} from "./quality/workflow-providers/runner.mjs";
import {
  DIRECT_MEDIA_PROVIDERS_EVIDENCE_SCHEMA_VERSION,
  DIRECT_MEDIA_PROVIDERS_GATE_PHASES,
  DIRECT_MEDIA_PROVIDERS_REPEAT_ATTEMPTS,
  DIRECT_MEDIA_PROVIDERS_REPEAT_SCENARIOS,
  DIRECT_MEDIA_PROVIDERS_REPEAT_TEST_NAMES,
  createDirectMediaProvidersCoverageRecord,
  createDirectMediaProvidersGenerationRecord,
  createDirectMediaProvidersRepeatRecord,
  parseDirectMediaProvidersRepeatReport,
} from "./quality/direct-media-providers/evidence.mjs";
import {
  auditDirectMediaProviders,
  scanDirectMediaProvidersProductionSources,
  validateDirectMediaProvidersLocalEvidence,
} from "./quality/direct-media-providers/audit.runtime.mjs";
import { resolveProviderCorePackageBootstrapPolicy } from "./verify-package.mjs";

export const DIRECT_MEDIA_PROVIDERS_PROVIDER_CONTRACT_TESTS = Object.freeze([
  "packages/model-ports/test/provider-contracts.test.ts",
  "packages/provider-adapters/test/direct-media-bindings.test.ts",
  "packages/provider-adapters/test/direct-media-task-bindings.test.ts",
  "packages/provider-adapters/test/direct-media-materialization.test.ts",
  "packages/provider-adapters/test/direct-media-schema-hardening.test.ts",
  "packages/provider-adapters/test/direct-media-async-runtime.test.ts",
  "packages/provider-adapters/test/dashscope-image.test.ts",
  "packages/provider-adapters/test/dashscope-video.test.ts",
  "packages/provider-adapters/test/dashscope-vision.test.ts",
  "packages/provider-adapters/test/token-plan-image.test.ts",
  "packages/provider-adapters/test/token-plan-video.test.ts",
  "packages/provider-adapters/test/openai-image.test.ts",
  "packages/provider-adapters/test/seedream-image.test.ts",
  "packages/provider-adapters/test/seedance-video.test.ts",
  "packages/provider-adapters/test/kling-video.test.ts",
  "packages/provider-adapters/test/media-http-transport.test.ts",
  "packages/provider-adapters/test/registry.test.ts",
]);

export const DIRECT_MEDIA_PROVIDERS_PROVIDER_COMPATIBILITY_TESTS = Object.freeze([
  "tests/contract/provider-legacy-compatibility.contract.test.ts",
  "packages/provider-adapters/test/dashscope-image.test.ts",
  "packages/provider-adapters/test/dashscope-video.test.ts",
  "packages/provider-adapters/test/dashscope-vision.test.ts",
  "packages/provider-adapters/test/kling-video.test.ts",
  "packages/provider-adapters/test/openai-compatible-text.test.ts",
  "packages/provider-adapters/test/openai-image.test.ts",
  "packages/provider-adapters/test/seedance-video.test.ts",
  "packages/provider-adapters/test/seedream-image.test.ts",
]);

export const DIRECT_MEDIA_PROVIDERS_COVERAGE_ARGS = Object.freeze([
  "run",
  "--config",
  "vitest.direct-media-providers.coverage.config.ts",
]);

export const DIRECT_MEDIA_PROVIDERS_TESTS = Object.freeze([
  "packages/persistence/test/direct-media-task-binding-persistence.test.ts",
  "apps/desktop/test/direct-media-composition.test.ts",
  "apps/desktop/test/direct-media-observations.test.ts",
  "apps/desktop/test/direct-media-recovery.test.ts",
  "apps/desktop/test/direct-media-resources.test.ts",
  "apps/desktop/test/ipc-handlers.test.ts",
  "apps/desktop/test/preload-api.test.ts",
  "apps/desktop/test/provider-configuration-coordinator.test.ts",
  "apps/desktop/test/provider-credential-bridge.test.ts",
  "apps/desktop/test/provider-credential-service.test.ts",
  "apps/desktop/test/provider-settings-migration.test.ts",
  "apps/desktop/test/provider-settings-service.test.ts",
  "apps/desktop/test/provider-settings.test.tsx",
  "apps/desktop/test/provider-utility-client.test.ts",
  "apps/desktop/test/renderer-app.test.tsx",
  "apps/desktop/test/utility-provider-host.test.ts",
  "apps/desktop/test/utility-execution-mode.test.ts",
  "apps/desktop/test/utility-runtime.test.ts",
  "apps/desktop/test/standard-services.test.ts",
  "tests/contract/direct-media-providers-evidence.test.ts",
  "tests/contract/direct-media-providers-production-boundaries.test.ts",
  "tests/smoke/providers.smoke.spec.ts",
]);

export const DIRECT_MEDIA_PROVIDERS_PHASE_DEADLINE_MS = Object.freeze({
  "check": 900_000,
  "coverage": 300_000,
  "desktop-build": 300_000,
  "e2e": 180_000,
  "focused-tests": 300_000,
  "native-smoke": 180_000,
  "package-verification": 900_000,
  "production-scan": 60_000,
  "provider-contracts": 300_000,
  "provider-compatibility": 600_000,
  "repeat": 300_000,
});

const repeatNamePattern = [
  "submits once, persists the accepted task, then materializes a terminal result",
  "restarts from the persisted recovery envelope without submitting again",
  "retries transient polling but never the accepted submission",
  "cancels an owned queued task and completes only after a durable safe failure",
].join("|");

function phaseBudget(phase, dependencies) {
  const clock = dependencies.phaseClock ?? Date.now;
  const durationMs = DIRECT_MEDIA_PROVIDERS_PHASE_DEADLINE_MS[phase];
  const startedAt = clock();
  if (!Number.isSafeInteger(durationMs) || durationMs < 1 || !Number.isFinite(startedAt)) {
    throw new TypeError(`Direct media providers ${phase} phase deadline is invalid`);
  }
  const deadlineAt = startedAt + durationMs;
  const remaining = () => {
    const value = Math.ceil(deadlineAt - clock());
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new Error(`Direct media providers ${phase} phase deadline exceeded`);
    }
    return value;
  };
  return Object.freeze({ remaining });
}

function childOutput(run) {
  return Buffer.concat([
    Buffer.isBuffer(run?.result?.stdout) ? run.result.stdout : Buffer.alloc(0),
    Buffer.isBuffer(run?.result?.stderr) ? run.result.stderr : Buffer.alloc(0),
  ]);
}

function combineRuns(runs) {
  return {
    externalConnections: runs.reduce((total, run) => total + run.externalConnections, 0),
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
    [context.nodeExecutable, resolve(context.repositoryRoot, "scripts", "verify-package.mjs"), ...args],
    context.platform,
    context.architecture,
  );
}

export function validateDirectMediaProvidersRepeatTests(tests) {
  if (!Array.isArray(tests) || tests.length !== DIRECT_MEDIA_PROVIDERS_REPEAT_TEST_NAMES.length) {
    throw new Error("Direct media providers repeat must pass all four exact async lifecycle scenarios once");
  }
  for (const expected of DIRECT_MEDIA_PROVIDERS_REPEAT_TEST_NAMES) {
    if (tests.filter(({ name, status }) => name === expected && status === "passed").length !== 1) {
      throw new Error("Direct media providers repeat must pass all four exact async lifecycle scenarios once");
    }
  }
  return Object.freeze(tests.map((test) => Object.freeze({ ...test })));
}

export async function runDirectMediaProvidersRepeatAttempt(attempt, context, dependencies = {}) {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-direct-media-providers-repeat-result-"));
  const outputPath = join(temporaryRoot, "result.json");
  try {
    const audit = await runWorkflowProvidersNodeCli(context, "vitest", "vitest", [
      "run",
      "packages/provider-adapters/test/direct-media-async-runtime.test.ts",
      "--testNamePattern",
      repeatNamePattern,
      "--reporter=json",
      `--outputFile=${outputPath}`,
    ], {
      ...dependencies,
      phase: `repeat-${String(attempt).padStart(2, "0")}`,
    });
    const report = await readFile(outputPath);
    return {
      externalConnections: audit.externalConnections,
      report,
      tests: parseDirectMediaProvidersRepeatReport(report),
    };
  } finally {
    await rm(temporaryRoot, { force: true, recursive: true });
  }
}

export async function runDirectMediaProvidersCoverage(dependencies = {}) {
  const context = await createWorkflowProvidersRunnerContext(dependencies);
  const initial = requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
  );
  const run = await runWorkflowProvidersNodeCli(
    context,
    "vitest",
    "vitest",
    DIRECT_MEDIA_PROVIDERS_COVERAGE_ARGS,
    { ...dependencies, phase: "coverage" },
  );
  requireCleanWorkflowProvidersSnapshot(await captureWorkflowProvidersRunnerSnapshot(context, dependencies), initial);
  const summary = JSON.parse(await readFile(
    join(context.repositoryRoot, "coverage", "direct-media-providers", "coverage-summary.json"),
    "utf8",
  ));
  return Object.freeze({
    branches: summary.total?.branches?.pct,
    externalConnections: run.externalConnections,
    lines: summary.total?.lines?.pct,
  });
}

export async function runDirectMediaProvidersRepeat(dependencies = {}) {
  const context = await createWorkflowProvidersRunnerContext(dependencies);
  const initial = requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
  );
  const attempts = [];
  for (let attempt = 1; attempt <= DIRECT_MEDIA_PROVIDERS_REPEAT_ATTEMPTS; attempt += 1) {
    const outcome = await (dependencies.runAttempt ?? runDirectMediaProvidersRepeatAttempt)(
      attempt,
      context,
      dependencies,
    );
    if (outcome?.externalConnections !== 0) {
      throw new Error("Direct media providers repeat recorded an external provider connection");
    }
    if (!Buffer.isBuffer(outcome.report)) {
      throw new Error("Direct media providers repeat JSON result is invalid");
    }
    const tests = validateDirectMediaProvidersRepeatTests(outcome.tests);
    const reportTests = parseDirectMediaProvidersRepeatReport(outcome.report);
    if (JSON.stringify(tests) !== JSON.stringify(reportTests)) {
      throw new Error("Direct media providers repeat machine report and declared tests disagree");
    }
    attempts.push(Object.freeze({ ...outcome, tests }));
    requireCleanWorkflowProvidersSnapshot(await captureWorkflowProvidersRunnerSnapshot(context, dependencies), initial);
  }
  return Object.freeze(attempts);
}

function phaseDetails(phase, details) {
  if (phase === "coverage") return { branches: details?.branches, lines: details?.lines };
  if (phase === "repeat") return { attempts: details?.attempts?.length };
  return {};
}

async function defaultRunDirectMediaProvidersPhase(phase, session, dependencies, budget) {
  const { context } = session;
  if (phase === "check") {
    const runLocalNodeCli = dependencies.runLocalNodeCli ?? runWorkflowProvidersBoundedNodeCli;
    const typecheck = await runLocalNodeCli(context, "typescript", "tsc", [
      "-p", "tsconfig.json", "--noEmit", "--pretty", "false",
    ], { ...dependencies, phase: "check-typecheck", timeoutMs: budget.remaining() });
    const tests = await runLocalNodeCli(context, "vitest", "vitest", [
      "run", "--testTimeout=20000",
    ], {
      ...dependencies,
      phase: "check-tests",
      timeoutMs: budget.remaining(),
    });
    return {
      externalConnections: null,
      output: Buffer.concat([childOutput(typecheck), childOutput(tests)]),
      details: {},
    };
  }
  if (phase === "provider-compatibility") {
    const run = await runWorkflowProvidersNodeCli(context, "vitest", "vitest", [
      "run", ...DIRECT_MEDIA_PROVIDERS_PROVIDER_COMPATIBILITY_TESTS,
    ], {
      ...dependencies,
      phase,
      timeoutMs: budget.remaining(),
    });
    return { ...combineRuns([run]), details: {} };
  }
  if (phase === "provider-contracts" || phase === "focused-tests") {
    const selected = phase === "provider-contracts" ? DIRECT_MEDIA_PROVIDERS_PROVIDER_CONTRACT_TESTS : DIRECT_MEDIA_PROVIDERS_TESTS;
    const run = await runWorkflowProvidersNodeCli(context, "vitest", "vitest", [
      "run", "--testTimeout=20000", ...selected,
    ], {
      ...dependencies,
      phase,
      timeoutMs: budget.remaining(),
    });
    return { ...combineRuns([run]), details: {} };
  }
  if (phase === "coverage") {
    const run = await runWorkflowProvidersNodeCli(
      context,
      "vitest",
      "vitest",
      DIRECT_MEDIA_PROVIDERS_COVERAGE_ARGS,
      { ...dependencies, phase, timeoutMs: budget.remaining() },
    );
    const summary = JSON.parse(await readFile(
      join(context.repositoryRoot, "coverage", "direct-media-providers", "coverage-summary.json"),
      "utf8",
    ));
    return {
      ...combineRuns([run]),
      details: { branches: summary.total?.branches?.pct, lines: summary.total?.lines?.pct },
    };
  }
  if (phase === "repeat") {
    const attempts = [];
    for (let attempt = 1; attempt <= DIRECT_MEDIA_PROVIDERS_REPEAT_ATTEMPTS; attempt += 1) {
      attempts.push(await (dependencies.runRepeatAttempt ?? runDirectMediaProvidersRepeatAttempt)(
        attempt,
        context,
        { ...dependencies, timeoutMs: budget.remaining() },
      ));
    }
    return {
      details: { attempts: attempts.map((attempt, index) => ({ attempt: index + 1, ...attempt })) },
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
    const run = await runWorkflowProvidersNodeCli(context, "@playwright/test", "playwright", [
      "test", "tests/e2e/provider-settings.electron.spec.ts",
    ], { ...dependencies, phase, timeoutMs: budget.remaining() });
    return { ...combineRuns([run]), details: {} };
  }
  if (phase === "desktop-build") {
    const run = await runWorkflowProvidersNodeCli(context, "electron-vite", "electron-vite", ["build"], {
      ...dependencies,
      cwd: join(context.repositoryRoot, "apps", "desktop"),
      phase,
      timeoutMs: budget.remaining(),
    });
    return { ...combineRuns([run]), details: {} };
  }
  if (phase === "package-verification") {
    const packaged = await runWorkflowProvidersNodeCli(context, "electron-builder", "electron-builder", [
      "--config", "../../electron-builder.yml", "--publish", "never", "--dir",
    ], {
      ...dependencies,
      cwd: join(context.repositoryRoot, "apps", "desktop"),
      phase: "package-build",
      timeoutMs: budget.remaining(),
    });
    const policy = packageBootstrapPolicy(context, ["release"]);
    const verified = await runNodeScript(context, "scripts/verify-package.mjs", ["release"], {
      ...dependencies,
      mediaRuntimeExecutables: policy.mediaRuntimeExecutables,
      phase: "package-verify",
      timeoutMs: budget.remaining(),
    });
    return { ...combineRuns([packaged, verified]), details: {} };
  }
  if (phase === "native-smoke") {
    const policy = packageBootstrapPolicy(context, ["--smoke", "release"]);
    const executable = packageSmokeExecutable(context);
    if (policy.packageSmokeExecutable !== executable) {
      throw new Error("Direct media providers package smoke executable policy is invalid");
    }
    const smoke = await runNodeScript(context, "scripts/verify-package.mjs", [
      "--smoke", "release",
    ], {
      ...dependencies,
      mediaRuntimeExecutables: policy.mediaRuntimeExecutables,
      packageSmokeExecutable: executable,
      phase: "native-smoke",
      timeoutMs: budget.remaining(),
    });
    return { ...combineRuns([smoke]), details: {} };
  }
  if (phase === "production-scan") {
    const result = await (dependencies.scanProduction ?? scanDirectMediaProvidersProductionSources)(
      context.repositoryRoot,
    );
    if (result !== "pass") throw new Error("Direct media providers production scan failed");
    return { details: {}, externalConnections: 0, output: Buffer.from("production-scan:PASS\n") };
  }
  throw new TypeError(`Unknown Direct media providers gate phase: ${phase}`);
}

export async function runDirectMediaProvidersPhase(phase, session, dependencies = {}) {
  const budget = phaseBudget(phase, dependencies);
  const outcome = await defaultRunDirectMediaProvidersPhase(phase, session, dependencies, budget);
  budget.remaining();
  return outcome;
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

export async function runDirectMediaProvidersGate(dependencies = {}) {
  const context = await createWorkflowProvidersRunnerContext(dependencies);
  const initial = requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
  );
  const generationId = dependencies.generationId ?? `provider-core-generation-${randomUUID()}`;
  const identity = gateIdentity(initial, generationId);
  const evidenceRoot = resolve(dependencies.evidenceRoot ?? context.repositoryRoot);
  const candidateRoot = join(evidenceRoot, "test-results", "direct-media-providers", initial.candidate);
  const localRoot = join(candidateRoot, "local");
  const claimRoot = join(candidateRoot, "claim");
  await mkdir(claimRoot, { mode: 0o700, recursive: true });
  const claimStore = await createProviderCoreEvidenceStore(claimRoot, { trustedRoot: evidenceRoot });
  const claim = await (dependencies.acquireClaim ?? acquireProviderCoreRepeatClaim)(claimRoot, {
    candidate: initial.candidate,
    generationId,
  }, { assertPath: claimStore.assertTrustedPath });
  const now = dependencies.now ?? (() => new Date());
  let failure;
  try {
    const store = await resetProviderCoreEvidenceRoot(localRoot, evidenceRoot);
    const startedAt = now().toISOString();
    await writeProviderCoreEvidenceAtomic(store, "generation.json", createDirectMediaProvidersGenerationRecord({
      ...constructorIdentity(identity),
      status: "gate-running",
      updatedAt: startedAt,
    }));
    const phaseRecords = [];
    let coverageRecord;
    let repeatRecord;
    for (const [index, phase] of DIRECT_MEDIA_PROVIDERS_GATE_PHASES.entries()) {
      requireCleanWorkflowProvidersSnapshot(await captureWorkflowProvidersRunnerSnapshot(context, dependencies), initial);
      const phaseStartedAt = now().toISOString();
      const outcome = await (dependencies.runPhase ?? runDirectMediaProvidersPhase)(phase, {
        context,
        identity,
        localRoot,
        store,
      }, dependencies);
      const expectedExternalConnections = phase === "check" ? null : 0;
      if (
        outcome?.externalConnections !== expectedExternalConnections ||
        !Buffer.isBuffer(outcome?.output)
      ) throw new Error(`Direct media providers gate phase is invalid: ${phase}`);
      const phaseCompletedAt = now().toISOString();
      const number = String(index + 1).padStart(2, "0");
      const logName = `phase-${number}.log`;
      await store.writeAtomic(logName, outcome.output);
      const record = Object.freeze({
        ...identity,
        completed_at: phaseCompletedAt,
        details: phaseDetails(phase, outcome.details),
        external_connections: expectedExternalConnections,
        index: index + 1,
        kind: "phase",
        name: phase,
        output_path: logName,
        output_sha256: sha256(outcome.output),
        schema_version: DIRECT_MEDIA_PROVIDERS_EVIDENCE_SCHEMA_VERSION,
        started_at: phaseStartedAt,
        status: "PASS",
        trust_scope: PROVIDER_CORE_LOCAL_TRUST_SCOPE,
      });
      await writeProviderCoreEvidenceAtomic(store, `phase-${number}.json`, record);
      phaseRecords.push(record);
      if (phase === "coverage") {
        coverageRecord = createDirectMediaProvidersCoverageRecord({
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
          throw new Error("Direct media providers repeat requires exactly 20 machine results");
        }
        const attempts = [];
        for (const [attemptIndex, rawAttempt] of outcome.details.attempts.entries()) {
          const tests = validateDirectMediaProvidersRepeatTests(rawAttempt.tests);
          const reportTests = parseDirectMediaProvidersRepeatReport(rawAttempt.report);
          if (JSON.stringify(tests) !== JSON.stringify(reportTests)) {
            throw new Error("Direct media providers repeat machine report and declared tests disagree");
          }
          if (rawAttempt.attempt !== attemptIndex + 1 || rawAttempt.externalConnections !== 0) {
            throw new Error("Direct media providers repeat attempt order or network evidence is invalid");
          }
          const attemptNumber = String(rawAttempt.attempt).padStart(2, "0");
          const resultName = `attempt-${attemptNumber}-result.json`;
          await store.writeAtomic(resultName, rawAttempt.report);
          await writeProviderCoreEvidenceAtomic(store, `attempt-${attemptNumber}.json`, {
            ...identity,
            attempt: rawAttempt.attempt,
            external_connections: 0,
            output_path: resultName,
            output_sha256: sha256(rawAttempt.report),
            scenarios: DIRECT_MEDIA_PROVIDERS_REPEAT_SCENARIOS,
            status: "PASS",
            tests,
          });
          attempts.push({
            attempt: rawAttempt.attempt,
            external_connections: 0,
            scenarios: DIRECT_MEDIA_PROVIDERS_REPEAT_SCENARIOS,
            status: "PASS",
          });
        }
        repeatRecord = createDirectMediaProvidersRepeatRecord({
          ...constructorIdentity(identity),
          attempts,
          completedAt: phaseCompletedAt,
        });
        await writeProviderCoreEvidenceAtomic(store, "repeat-summary.json", repeatRecord);
      }
      requireCleanWorkflowProvidersSnapshot(await captureWorkflowProvidersRunnerSnapshot(context, dependencies), initial);
    }
    if (coverageRecord === undefined || repeatRecord === undefined) {
      throw new Error("Direct media providers full gate evidence is incomplete");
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
      schema_version: DIRECT_MEDIA_PROVIDERS_EVIDENCE_SCHEMA_VERSION,
      started_at: startedAt,
      status: "PASS",
      trust_scope: PROVIDER_CORE_LOCAL_TRUST_SCOPE,
    });
    await writeProviderCoreEvidenceAtomic(store, "generation.json", createDirectMediaProvidersGenerationRecord({
      ...constructorIdentity(identity),
      status: "gate-passed",
      updatedAt: completedAt,
    }));
    const evidence = await validateDirectMediaProvidersLocalEvidence({
      candidate: initial.candidate,
      evidenceRoot,
      now: now(),
    });
    requireCleanWorkflowProvidersSnapshot(await captureWorkflowProvidersRunnerSnapshot(context, dependencies), initial);
    const audit = auditDirectMediaProviders({
      candidate: initial.candidate,
      candidateClean: true,
      evidence,
      evidenceCandidate: initial.candidate,
      packageScan: "pass",
    });
    if (audit.local_status !== "LOCAL_PASS") {
      throw new Error("Direct media providers full local gate audit failed");
    }
    const auditAt = now().toISOString();
    await writeProviderCoreEvidenceAtomic(store, "audit.json", {
      ...identity,
      completed_at: auditAt,
      kind: "audit",
      local_status: audit.local_status,
      schema_version: DIRECT_MEDIA_PROVIDERS_EVIDENCE_SCHEMA_VERSION,
      status: "PASS",
      trusted_ci_status: audit.trusted_ci_status,
    });
    await writeProviderCoreEvidenceAtomic(store, "generation.json", createDirectMediaProvidersGenerationRecord({
      ...constructorIdentity(identity),
      status: "audited",
      updatedAt: auditAt,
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
      throw new AggregateError([failure, cleanupError], "Direct media providers gate and claim cleanup failed");
    }
  }
}

export async function runDirectMediaProvidersTests(dependencies = {}) {
  const context = await createWorkflowProvidersRunnerContext(dependencies);
  const initial = requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
  );
  await runWorkflowProvidersNodeCli(context, "vitest", "vitest", [
    "run", "--testTimeout=20000", ...DIRECT_MEDIA_PROVIDERS_PROVIDER_CONTRACT_TESTS, ...DIRECT_MEDIA_PROVIDERS_TESTS,
  ], { ...dependencies, phase: "test" });
  await runDirectMediaProvidersCoverage({ ...dependencies, executionContext: context });
  await runDirectMediaProvidersRepeat({ ...dependencies, executionContext: context });
  await runWorkflowProvidersNodeCli(context, "@playwright/test", "playwright", [
    "test", "tests/e2e/provider-settings.electron.spec.ts",
  ], { ...dependencies, phase: "e2e" });
  requireCleanWorkflowProvidersSnapshot(await captureWorkflowProvidersRunnerSnapshot(context, dependencies), initial);
  return 0;
}

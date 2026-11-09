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
  createSpeechProvidersCheckEnvironment,
  validateSpeechProvidersCheckPreflight,
} from "./run-speech-providers-check.runtime.mjs";
import {
  captureWorkflowProvidersRunnerSnapshot,
  createWorkflowProvidersRunnerContext,
  requireCleanWorkflowProvidersSnapshot,
  runWorkflowProvidersBoundedNodeCli,
  runWorkflowProvidersNodeCli,
} from "./quality/workflow-providers/runner.mjs";
import {
  SPEECH_PROVIDERS_EVIDENCE_SCHEMA_VERSION,
  SPEECH_PROVIDERS_GATE_PHASES,
  SPEECH_PROVIDERS_REPEAT_ATTEMPTS,
  SPEECH_PROVIDERS_REPEAT_SAFE_RESULT_SHA256,
  SPEECH_PROVIDERS_REPEAT_SCENARIOS,
  SPEECH_PROVIDERS_REPEAT_TEST_NAMES,
  createSpeechProvidersCoverageRecord,
  createSpeechProvidersGenerationRecord,
  createSpeechProvidersRepeatRecord,
  parseSpeechProvidersRepeatReport,
} from "./quality/speech-providers/evidence.mjs";
import {
  auditSpeechProviders,
  scanSpeechProvidersProductionSources,
  validateSpeechProvidersLocalEvidence,
} from "./quality/speech-providers/audit.runtime.mjs";
import { resolveProviderCorePackageBootstrapPolicy } from "./verify-package.mjs";

export const SPEECH_PROVIDERS_SPEECH_CONTRACT_TESTS = Object.freeze([
  "packages/contracts/test/ipc.test.ts",
  "packages/media/test/speech-audio-processor.test.ts",
  "packages/model-ports/test/provider-contracts.test.ts",
  "packages/model-ports/test/speech.test.ts",
  "packages/provider-adapters/test/comfyui-workflow.test.ts",
  "packages/provider-adapters/test/edge-speech-registration.test.ts",
  "packages/provider-adapters/test/tts-binding-catalog.test.ts",
  "packages/provider-adapters/test/tts-request-codecs.test.ts",
  "packages/provider-adapters/test/tts-response-codecs.test.ts",
  "packages/provider-adapters/test/speech-http-transport.test.ts",
  "packages/provider-adapters/test/direct-tts-adapter.test.ts",
  "packages/provider-adapters/test/token-plan-tts.test.ts",
  "packages/provider-adapters/test/direct-tts-provider-matrix.test.ts",
  "packages/provider-adapters/test/provider-speech-adapter.test.ts",
  "packages/provider-adapters/test/registry.test.ts",
  "packages/provider-adapters/test/workflow-bundle.test.ts",
  "packages/provider-adapters/test/workflow-speech-adapter.test.ts",
  "tests/contract/speech-providers-production-boundaries.test.ts",
  "tests/contract/speech-providers-runtime.contract.test.ts",
  "tests/contract/direct-tts-provider-matrix.test.ts",
]);

export const SPEECH_PROVIDERS_COVERAGE_ARGS = Object.freeze([
  "run",
  "--config",
  "vitest.speech-providers.coverage.config.ts",
]);

export const SPEECH_PROVIDERS_TESTS = Object.freeze([
  "apps/desktop/test/ipc-handlers.test.ts",
  "apps/desktop/test/preload-api.test.ts",
  "apps/desktop/test/provider-settings-catalog.test.ts",
  "apps/desktop/test/provider-settings-migration.test.ts",
  "apps/desktop/test/provider-settings-service.test.ts",
  "apps/desktop/test/provider-settings.test.tsx",
  "apps/desktop/test/renderer-app.test.tsx",
  "apps/desktop/test/utility-execution-mode.test.ts",
  "apps/desktop/test/utility-edge-speech-runtime.test.ts",
  "apps/desktop/test/utility-edge-speech-websocket.test.ts",
  "apps/desktop/test/utility-direct-speech-finalizer.test.ts",
  "apps/desktop/test/utility-provider-host.test.ts",
  "apps/desktop/test/utility-runtime.test.ts",
  "apps/desktop/test/utility-speech-adapters.test.ts",
  "apps/desktop/test/utility-speech-artifacts.test.ts",
  "apps/desktop/test/provider-workflow-host.test.ts",
  "apps/desktop/test/standard-services-adversarial.test.ts",
  "apps/desktop/test/standard-services.test.ts",
  "packages/persistence/test/provider-snapshot-store.test.ts",
  "tests/contract/speech-providers-evidence.test.ts",
  "tests/integration/speech-providers-runtime.test.ts",
  "tests/integration/standard-provider.test.ts",
]);

export const SPEECH_PROVIDERS_PHASE_DEADLINE_MS = Object.freeze({
  "check": 900_000,
  "coverage": 300_000,
  "desktop-build": 300_000,
  // Four Quick Create cases (1,080s), two settings cases (90s), plus startup/cleanup.
  "e2e": 1_800_000,
  "focused-tests": 300_000,
  "native-smoke": 180_000,
  "package-verification": 900_000,
  "production-scan": 60_000,
  "repeat": 600_000,
  "speech-contracts": 300_000,
});

export { createSpeechProvidersCheckEnvironment, validateSpeechProvidersCheckPreflight };

const repeatNamePattern = [
  "keeps task leases isolated, restores A, and repeats Edge safely",
  "executes only reviewed ComfyUI tts-edge Speech",
  "closes an active Edge client exactly once",
].join("|");

function phaseBudget(phase, dependencies) {
  const clock = dependencies.phaseClock ?? Date.now;
  const durationMs = SPEECH_PROVIDERS_PHASE_DEADLINE_MS[phase];
  const startedAt = clock();
  if (!Number.isSafeInteger(durationMs) || durationMs < 1 || !Number.isFinite(startedAt)) {
    throw new TypeError(`Speech providers ${phase} phase deadline is invalid`);
  }
  const deadlineAt = startedAt + durationMs;
  const remaining = () => {
    const value = Math.ceil(deadlineAt - clock());
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new Error(`Speech providers ${phase} phase deadline exceeded`);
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

function developmentMediaRuntimeExecutables(context) {
  const directory = join(
    context.repositoryRoot,
    ".cache",
    "ffmpeg",
    `${context.platform}-${context.architecture}`,
  );
  const suffix = context.platform === "win32" ? ".exe" : "";
  return Object.freeze({
    [join(directory, `ffmpeg${suffix}`)]: "ffmpeg",
    [join(directory, `ffprobe${suffix}`)]: "ffprobe",
  });
}

export function validateSpeechProvidersRepeatTests(tests) {
  if (!Array.isArray(tests) || tests.length !== SPEECH_PROVIDERS_REPEAT_TEST_NAMES.length) {
    throw new Error("Speech providers repeat must pass all three exact Speech runtime scenarios once");
  }
  for (const expected of SPEECH_PROVIDERS_REPEAT_TEST_NAMES) {
    if (tests.filter(({ name, status }) => name === expected && status === "passed").length !== 1) {
      throw new Error("Speech providers repeat must pass all three exact Speech runtime scenarios once");
    }
  }
  return Object.freeze(tests.map((test) => Object.freeze({ ...test })));
}

export async function runSpeechProvidersRepeatAttempt(attempt, context, dependencies = {}) {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-speech-providers-repeat-result-"));
  const outputPath = join(temporaryRoot, "result.json");
  try {
    const audit = await runWorkflowProvidersNodeCli(context, "vitest", "vitest", [
      "run",
      "tests/integration/speech-providers-runtime.test.ts",
      "--testNamePattern",
      repeatNamePattern,
      "--reporter=json",
      `--outputFile=${outputPath}`,
    ], {
      ...dependencies,
      mediaRuntimeExecutables: developmentMediaRuntimeExecutables(context),
      phase: `repeat-${String(attempt).padStart(2, "0")}`,
    });
    const report = await readFile(outputPath);
    return {
      externalConnections: audit.externalConnections,
      paidOperations: 0,
      report,
      safeResultSha256: SPEECH_PROVIDERS_REPEAT_SAFE_RESULT_SHA256,
      tests: parseSpeechProvidersRepeatReport(report),
    };
  } finally {
    await rm(temporaryRoot, { force: true, recursive: true });
  }
}

export async function runSpeechProvidersCoverage(dependencies = {}) {
  const context = await createWorkflowProvidersRunnerContext(dependencies);
  const initial = requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
  );
  const run = await runWorkflowProvidersNodeCli(context, "vitest", "vitest", SPEECH_PROVIDERS_COVERAGE_ARGS, {
    ...dependencies,
    mediaRuntimeExecutables: developmentMediaRuntimeExecutables(context),
    phase: "coverage",
  });
  requireCleanWorkflowProvidersSnapshot(await captureWorkflowProvidersRunnerSnapshot(context, dependencies), initial);
  const summary = JSON.parse(await readFile(
    join(context.repositoryRoot, "coverage", "speech-providers", "coverage-summary.json"),
    "utf8",
  ));
  return Object.freeze({
    branches: summary.total?.branches?.pct,
    externalConnections: run.externalConnections,
    functions: summary.total?.functions?.pct,
    lines: summary.total?.lines?.pct,
    statements: summary.total?.statements?.pct,
  });
}

export async function runSpeechProvidersRepeat(dependencies = {}) {
  const context = await createWorkflowProvidersRunnerContext(dependencies);
  const initial = requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
  );
  const attempts = [];
  for (let attempt = 1; attempt <= SPEECH_PROVIDERS_REPEAT_ATTEMPTS; attempt += 1) {
    const outcome = await (dependencies.runAttempt ?? runSpeechProvidersRepeatAttempt)(
      attempt,
      context,
      dependencies,
    );
    if (outcome?.externalConnections !== 0) {
      throw new Error("Speech providers repeat recorded an external provider connection");
    }
    if (outcome?.paidOperations !== 0) {
      throw new Error("Speech providers repeat recorded a paid provider operation");
    }
    if (outcome?.safeResultSha256 !== SPEECH_PROVIDERS_REPEAT_SAFE_RESULT_SHA256) {
      throw new Error("Speech providers repeat safe result digest is invalid");
    }
    if (!Buffer.isBuffer(outcome.report)) {
      throw new Error("Speech providers repeat JSON result is invalid");
    }
    const tests = validateSpeechProvidersRepeatTests(outcome.tests);
    const reportTests = parseSpeechProvidersRepeatReport(outcome.report);
    if (JSON.stringify(tests) !== JSON.stringify(reportTests)) {
      throw new Error("Speech providers repeat machine report and declared tests disagree");
    }
    attempts.push(Object.freeze({ ...outcome, tests }));
    requireCleanWorkflowProvidersSnapshot(await captureWorkflowProvidersRunnerSnapshot(context, dependencies), initial);
  }
  return Object.freeze(attempts);
}

function phaseDetails(phase, details) {
  if (phase === "coverage") {
    return {
      branches: details?.branches,
      functions: details?.functions,
      lines: details?.lines,
      statements: details?.statements,
    };
  }
  if (phase === "repeat") {
    return {
      attempts: details?.attempts?.length,
      paid_operations: details?.attempts?.reduce(
        (total, attempt) => total + attempt.paidOperations,
        0,
      ),
    };
  }
  return {};
}

async function defaultRunSpeechProvidersPhase(phase, session, dependencies, budget) {
  const { context } = session;
  if (phase === "check") {
    if (dependencies.checkPreflight !== undefined) {
      const preflight = validateSpeechProvidersCheckPreflight(dependencies.checkPreflight, {
        candidate: session.identity.candidate,
        safeSnapshotId: session.identity.safe_snapshot_id,
        safeSnapshotSha256: session.identity.safe_snapshot_sha256,
      });
      return {
        details: {},
        externalConnections: null,
        output: preflight.output,
      };
    }
    const runLocalNodeCli = dependencies.runLocalNodeCli ?? runWorkflowProvidersBoundedNodeCli;
    const checkContext = Object.freeze({
      ...context,
      environment: createSpeechProvidersCheckEnvironment(context.environment),
    });
    const typecheck = await runLocalNodeCli(checkContext, "typescript", "tsc", [
      "-p", "tsconfig.json", "--noEmit", "--pretty", "false",
    ], { ...dependencies, phase: "check-typecheck", timeoutMs: budget.remaining() });
    const tests = await runLocalNodeCli(checkContext, "vitest", "vitest", [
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
  if (phase === "speech-contracts" || phase === "focused-tests") {
    const selected = phase === "speech-contracts" ? SPEECH_PROVIDERS_SPEECH_CONTRACT_TESTS : SPEECH_PROVIDERS_TESTS;
    const run = await runWorkflowProvidersNodeCli(context, "vitest", "vitest", [
      "run", "--testTimeout=20000", ...selected,
    ], {
      ...dependencies,
      mediaRuntimeExecutables: developmentMediaRuntimeExecutables(context),
      phase,
      timeoutMs: budget.remaining(),
    });
    return { ...combineRuns([run]), details: {} };
  }
  if (phase === "coverage") {
    const run = await runWorkflowProvidersNodeCli(context, "vitest", "vitest", SPEECH_PROVIDERS_COVERAGE_ARGS, {
      ...dependencies,
      mediaRuntimeExecutables: developmentMediaRuntimeExecutables(context),
      phase,
      timeoutMs: budget.remaining(),
    });
    const summary = JSON.parse(await readFile(
      join(context.repositoryRoot, "coverage", "speech-providers", "coverage-summary.json"),
      "utf8",
    ));
    return {
      ...combineRuns([run]),
      details: {
        branches: summary.total?.branches?.pct,
        functions: summary.total?.functions?.pct,
        lines: summary.total?.lines?.pct,
        statements: summary.total?.statements?.pct,
      },
    };
  }
  if (phase === "repeat") {
    const attempts = [];
    for (let attempt = 1; attempt <= SPEECH_PROVIDERS_REPEAT_ATTEMPTS; attempt += 1) {
      attempts.push(await (dependencies.runRepeatAttempt ?? runSpeechProvidersRepeatAttempt)(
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
        safe_result_sha256: attempt.safeResultSha256,
      })))}\n`),
    };
  }
  if (phase === "e2e") {
    const run = await runWorkflowProvidersNodeCli(context, "@playwright/test", "playwright", [
      "test",
      "tests/e2e/provider-settings.electron.spec.ts",
      "tests/e2e/quick-create.electron.spec.ts",
      "--workers=1",
    ], {
      ...dependencies,
      mediaRuntimeExecutables: developmentMediaRuntimeExecutables(context),
      phase,
      timeoutMs: budget.remaining(),
    });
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
      throw new Error("Speech providers package smoke executable policy is invalid");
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
    const result = await (dependencies.scanProduction ?? scanSpeechProvidersProductionSources)(
      context.repositoryRoot,
    );
    if (result !== "pass") throw new Error("Speech providers production scan failed");
    return { details: {}, externalConnections: 0, output: Buffer.from("production-scan:PASS\n") };
  }
  throw new TypeError(`Unknown Speech providers gate phase: ${phase}`);
}

export async function runSpeechProvidersPhase(phase, session, dependencies = {}) {
  const budget = phaseBudget(phase, dependencies);
  const outcome = await defaultRunSpeechProvidersPhase(phase, session, dependencies, budget);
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

export async function runSpeechProvidersGate(dependencies = {}) {
  const context = await createWorkflowProvidersRunnerContext(dependencies);
  const initial = requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
  );
  const checkPreflight = dependencies.checkPreflight === undefined
    ? undefined
    : validateSpeechProvidersCheckPreflight(dependencies.checkPreflight, initial);
  const phaseDependencies = checkPreflight === undefined
    ? dependencies
    : { ...dependencies, checkPreflight };
  const generationId = dependencies.generationId ?? `provider-core-generation-${randomUUID()}`;
  const identity = gateIdentity(initial, generationId);
  const evidenceRoot = resolve(dependencies.evidenceRoot ?? context.repositoryRoot);
  const candidateRoot = join(evidenceRoot, "test-results", "speech-providers", initial.candidate);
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
    const startedAt = checkPreflight?.startedAt ?? now().toISOString();
    await writeProviderCoreEvidenceAtomic(store, "generation.json", createSpeechProvidersGenerationRecord({
      ...constructorIdentity(identity),
      status: "gate-running",
      updatedAt: startedAt,
    }));
    const phaseRecords = [];
    let coverageRecord;
    let repeatRecord;
    for (const [index, phase] of SPEECH_PROVIDERS_GATE_PHASES.entries()) {
      requireCleanWorkflowProvidersSnapshot(await captureWorkflowProvidersRunnerSnapshot(context, dependencies), initial);
      const observedStartedAt = now().toISOString();
      const outcome = await (dependencies.runPhase ?? runSpeechProvidersPhase)(phase, {
        context,
        identity,
        localRoot,
        store,
      }, phaseDependencies);
      const expectedExternalConnections = phase === "check" ? null : 0;
      if (
        outcome?.externalConnections !== expectedExternalConnections ||
        !Buffer.isBuffer(outcome?.output)
      ) throw new Error(`Speech providers gate phase is invalid: ${phase}`);
      const observedCompletedAt = now().toISOString();
      const phaseStartedAt = phase === "check" && checkPreflight !== undefined
        ? checkPreflight.startedAt
        : observedStartedAt;
      const phaseCompletedAt = phase === "check" && checkPreflight !== undefined
        ? checkPreflight.completedAt
        : observedCompletedAt;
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
        schema_version: SPEECH_PROVIDERS_EVIDENCE_SCHEMA_VERSION,
        started_at: phaseStartedAt,
        status: "PASS",
        trust_scope: PROVIDER_CORE_LOCAL_TRUST_SCOPE,
      });
      await writeProviderCoreEvidenceAtomic(store, `phase-${number}.json`, record);
      phaseRecords.push(record);
      if (phase === "coverage") {
        coverageRecord = createSpeechProvidersCoverageRecord({
          ...constructorIdentity(identity),
          branches: outcome.details?.branches,
          completedAt: phaseCompletedAt,
          externalConnections: 0,
          functions: outcome.details?.functions,
          lines: outcome.details?.lines,
          statements: outcome.details?.statements,
        });
        await writeProviderCoreEvidenceAtomic(store, "coverage.json", coverageRecord);
      }
      if (phase === "repeat") {
        if (!Array.isArray(outcome.details?.attempts) || outcome.details.attempts.length !== 20) {
          throw new Error("Speech providers repeat requires exactly 20 machine results");
        }
        const attempts = [];
        for (const [attemptIndex, rawAttempt] of outcome.details.attempts.entries()) {
          const tests = validateSpeechProvidersRepeatTests(rawAttempt.tests);
          const reportTests = parseSpeechProvidersRepeatReport(rawAttempt.report);
          if (JSON.stringify(tests) !== JSON.stringify(reportTests)) {
            throw new Error("Speech providers repeat machine report and declared tests disagree");
          }
          if (
            rawAttempt.attempt !== attemptIndex + 1 ||
            rawAttempt.externalConnections !== 0 ||
            rawAttempt.paidOperations !== 0 ||
            rawAttempt.safeResultSha256 !== SPEECH_PROVIDERS_REPEAT_SAFE_RESULT_SHA256
          ) {
            throw new Error("Speech providers repeat attempt order, cost, or safe result evidence is invalid");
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
            paid_operations: 0,
            safe_result_sha256: SPEECH_PROVIDERS_REPEAT_SAFE_RESULT_SHA256,
            scenarios: SPEECH_PROVIDERS_REPEAT_SCENARIOS,
            status: "PASS",
            tests,
          });
          attempts.push({
            attempt: rawAttempt.attempt,
            external_connections: 0,
            paid_operations: 0,
            safe_result_sha256: SPEECH_PROVIDERS_REPEAT_SAFE_RESULT_SHA256,
            scenarios: SPEECH_PROVIDERS_REPEAT_SCENARIOS,
            status: "PASS",
          });
        }
        repeatRecord = createSpeechProvidersRepeatRecord({
          ...constructorIdentity(identity),
          attempts,
          completedAt: phaseCompletedAt,
        });
        await writeProviderCoreEvidenceAtomic(store, "repeat-summary.json", repeatRecord);
      }
      requireCleanWorkflowProvidersSnapshot(await captureWorkflowProvidersRunnerSnapshot(context, dependencies), initial);
    }
    if (coverageRecord === undefined || repeatRecord === undefined) {
      throw new Error("Speech providers full gate evidence is incomplete");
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
      schema_version: SPEECH_PROVIDERS_EVIDENCE_SCHEMA_VERSION,
      started_at: startedAt,
      status: "PASS",
      trust_scope: PROVIDER_CORE_LOCAL_TRUST_SCOPE,
    });
    await writeProviderCoreEvidenceAtomic(store, "generation.json", createSpeechProvidersGenerationRecord({
      ...constructorIdentity(identity),
      status: "gate-passed",
      updatedAt: completedAt,
    }));
    const evidence = await validateSpeechProvidersLocalEvidence({
      candidate: initial.candidate,
      evidenceRoot,
      now: now(),
    });
    requireCleanWorkflowProvidersSnapshot(await captureWorkflowProvidersRunnerSnapshot(context, dependencies), initial);
    const audit = auditSpeechProviders({
      candidate: initial.candidate,
      candidateClean: true,
      evidence,
      evidenceCandidate: initial.candidate,
      packageScan: "pass",
    });
    if (audit.local_status !== "LOCAL_PASS") {
      throw new Error("Speech providers full local gate audit failed");
    }
    const auditAt = now().toISOString();
    await writeProviderCoreEvidenceAtomic(store, "audit.json", {
      ...identity,
      completed_at: auditAt,
      kind: "audit",
      local_status: audit.local_status,
      schema_version: SPEECH_PROVIDERS_EVIDENCE_SCHEMA_VERSION,
      status: "PASS",
      trusted_ci_status: audit.trusted_ci_status,
    });
    await writeProviderCoreEvidenceAtomic(store, "generation.json", createSpeechProvidersGenerationRecord({
      ...constructorIdentity(identity),
      status: "audited",
      updatedAt: auditAt,
    }));
    const finalEvidence = await validateSpeechProvidersLocalEvidence({
      candidate: initial.candidate,
      evidenceRoot,
      now: now(),
    });
    if (finalEvidence !== "pass") {
      throw new Error("Speech providers final local evidence validation failed");
    }
    requireCleanWorkflowProvidersSnapshot(await captureWorkflowProvidersRunnerSnapshot(context, dependencies), initial);
    return audit;
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      await claim.release();
    } catch (cleanupError) {
      if (failure === undefined) throw cleanupError;
      throw new AggregateError([failure, cleanupError], "Speech providers gate and claim cleanup failed");
    }
  }
}

export async function runSpeechProvidersTests(dependencies = {}) {
  const context = await createWorkflowProvidersRunnerContext(dependencies);
  const initial = requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
  );
  await runWorkflowProvidersNodeCli(context, "vitest", "vitest", [
    "run", "--testTimeout=20000", ...SPEECH_PROVIDERS_SPEECH_CONTRACT_TESTS, ...SPEECH_PROVIDERS_TESTS,
  ], {
    ...dependencies,
    mediaRuntimeExecutables: developmentMediaRuntimeExecutables(context),
    phase: "test",
  });
  await runSpeechProvidersCoverage({ ...dependencies, executionContext: context });
  await runSpeechProvidersRepeat({ ...dependencies, executionContext: context });
  await runWorkflowProvidersNodeCli(context, "@playwright/test", "playwright", [
    "test",
    "tests/e2e/provider-settings.electron.spec.ts",
    "tests/e2e/quick-create.electron.spec.ts",
    "--workers=1",
  ], {
    ...dependencies,
    mediaRuntimeExecutables: developmentMediaRuntimeExecutables(context),
    phase: "e2e",
  });
  requireCleanWorkflowProvidersSnapshot(await captureWorkflowProvidersRunnerSnapshot(context, dependencies), initial);
  return 0;
}

import {
  captureWorkflowProvidersRunnerSnapshot,
  createWorkflowProvidersRunnerContext,
  requireCleanWorkflowProvidersSnapshot,
  runWorkflowProvidersBoundedNodeCli,
} from "./quality/workflow-providers/runner.mjs";
import { isProviderCoreCandidate, isProviderCoreTimestamp } from "./quality/provider-core/evidence-schema.mjs";
import { snapshotEnvironment } from "./quality/provider-core/execution-context.mjs";

const maximumCheckOutputBytes = 64 * 1024 * 1024;
const checkDeadlineMs = 900_000;

function childOutput(run) {
  return Buffer.concat([
    Buffer.isBuffer(run?.result?.stdout) ? run.result.stdout : Buffer.alloc(0),
    Buffer.isBuffer(run?.result?.stderr) ? run.result.stderr : Buffer.alloc(0),
  ]);
}

export function createSpeechProvidersCheckEnvironment(environment) {
  const captured = snapshotEnvironment(environment);
  return Object.freeze(Object.fromEntries(
    Object.entries(captured).filter(([name]) =>
      name !== "NODE_OPTIONS" && !name.startsWith("ONEPIX_PROVIDER_CORE_")),
  ));
}

export function validateSpeechProvidersCheckPreflight(value, snapshot) {
  const keys = [
    "candidate",
    "completedAt",
    "externalConnections",
    "output",
    "safeSnapshotId",
    "safeSnapshotSha256",
    "startedAt",
  ];
  if (
    value === null ||
    typeof value !== "object" ||
    Object.keys(value).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key)) ||
    !isProviderCoreCandidate(value.candidate) ||
    value.candidate !== snapshot?.candidate ||
    value.safeSnapshotId !== snapshot?.safeSnapshotId ||
    value.safeSnapshotSha256 !== snapshot?.safeSnapshotSha256 ||
    !isProviderCoreTimestamp(value.startedAt) ||
    !isProviderCoreTimestamp(value.completedAt) ||
    Date.parse(value.startedAt) > Date.parse(value.completedAt) ||
    value.externalConnections !== null ||
    !Buffer.isBuffer(value.output) ||
    value.output.length === 0 ||
    value.output.length > maximumCheckOutputBytes
  ) {
    throw new TypeError("Speech providers check preflight evidence is invalid or candidate-mismatched");
  }
  return Object.freeze({
    ...value,
    output: Buffer.from(value.output),
  });
}

export async function runSpeechProvidersCheckPreflight(dependencies = {}) {
  const context = await createWorkflowProvidersRunnerContext(dependencies);
  if (
    Object.hasOwn(context.environment, "NODE_OPTIONS") ||
    Object.keys(context.environment).some((name) => name.startsWith("ONEPIX_PROVIDER_CORE_"))
  ) {
    throw new Error("Speech providers full check must run before the PROVIDER_CORE root guard is installed");
  }
  const initial = requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
  );
  const checkContext = Object.freeze({
    ...context,
    environment: createSpeechProvidersCheckEnvironment(context.environment),
  });
  const runLocalNodeCli = dependencies.runLocalNodeCli ?? runWorkflowProvidersBoundedNodeCli;
  const phaseClock = dependencies.phaseClock ?? Date.now;
  const now = dependencies.now ?? (() => new Date());
  const deadlineAt = phaseClock() + checkDeadlineMs;
  const remaining = () => {
    const value = Math.ceil(deadlineAt - phaseClock());
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new Error("Speech providers check preflight deadline exceeded");
    }
    return value;
  };
  const startedAt = now().toISOString();
  const typecheck = await runLocalNodeCli(checkContext, "typescript", "tsc", [
    "-p", "tsconfig.json", "--noEmit", "--pretty", "false",
  ], { ...dependencies, phase: "check-typecheck", timeoutMs: remaining() });
  const tests = await runLocalNodeCli(checkContext, "vitest", "vitest", [
    "run", "--testTimeout=20000",
  ], { ...dependencies, phase: "check-tests", timeoutMs: remaining() });
  const completedAt = now().toISOString();
  remaining();
  requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
    initial,
  );
  return validateSpeechProvidersCheckPreflight({
    candidate: initial.candidate,
    completedAt,
    externalConnections: null,
    output: Buffer.concat([childOutput(typecheck), childOutput(tests)]),
    safeSnapshotId: initial.safeSnapshotId,
    safeSnapshotSha256: initial.safeSnapshotSha256,
    startedAt,
  }, initial);
}

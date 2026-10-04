import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isProviderCoreCandidate, isProviderCoreTimestamp } from "./quality/provider-core/evidence-schema.mjs";
import { snapshotEnvironment } from "./quality/provider-core/execution-context.mjs";
import {
  captureWorkflowProvidersRunnerSnapshot,
  createWorkflowProvidersRunnerContext,
  requireCleanWorkflowProvidersSnapshot,
  runWorkflowProvidersBoundedNodeCli,
} from "./quality/workflow-providers/runner.mjs";

const maximumCheckOutputBytes = 64 * 1_024 * 1_024;
const maximumCheckReportBytes = 128 * 1_024 * 1_024;
const checkDeadlineMs = 1_800_000;

function childOutput(run) {
  return Buffer.concat([
    Buffer.isBuffer(run?.result?.stdout) ? run.result.stdout : Buffer.alloc(0),
    Buffer.isBuffer(run?.result?.stderr) ? run.result.stderr : Buffer.alloc(0),
  ]);
}

export function createProviderVerificationCheckEnvironment(environment) {
  const captured = snapshotEnvironment(environment);
  return Object.freeze(Object.fromEntries(
    Object.entries(captured).filter(([name]) =>
      name !== "NODE_OPTIONS" && !name.startsWith("ONEPIX_PROVIDER_CORE_"),
    ),
  ));
}

export function validateProviderVerificationCheckPreflight(value, snapshot) {
  const keys = [
    "candidate",
    "completedAt",
    "externalConnections",
    "output",
    "report",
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
    value.externalConnections !== 0 ||
    !Buffer.isBuffer(value.output) ||
    value.output.length < 1 ||
    value.output.length > maximumCheckOutputBytes ||
    !Buffer.isBuffer(value.report) ||
    value.report.length < 2 ||
    value.report.length > maximumCheckReportBytes
  ) {
    throw new TypeError(
      "ProviderVerification check preflight evidence is invalid or candidate-mismatched",
    );
  }
  return Object.freeze({
    ...value,
    output: Buffer.from(value.output),
    report: Buffer.from(value.report),
  });
}

export async function runProviderVerificationCheckPreflight(dependencies = {}) {
  const context = await createWorkflowProvidersRunnerContext(dependencies);
  if (
    Object.hasOwn(context.environment, "NODE_OPTIONS") ||
    Object.keys(context.environment).some((name) => name.startsWith("ONEPIX_PROVIDER_CORE_"))
  ) {
    throw new Error("ProviderVerification full check must run before the PROVIDER_CORE root guard is installed");
  }
  const initial = requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
  );
  const checkContext = Object.freeze({
    ...context,
    environment: createProviderVerificationCheckEnvironment(context.environment),
  });
  const runLocalNodeCli = dependencies.runLocalNodeCli ?? runWorkflowProvidersBoundedNodeCli;
  const phaseClock = dependencies.phaseClock ?? Date.now;
  const now = dependencies.now ?? (() => new Date());
  const deadlineAt = phaseClock() + checkDeadlineMs;
  const remaining = () => {
    const value = Math.ceil(deadlineAt - phaseClock());
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new Error("ProviderVerification check preflight deadline exceeded");
    }
    return value;
  };
  const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-provider-verification-check-"));
  const reportPath = join(temporaryRoot, "vitest-result.json");
  try {
    const startedAt = now().toISOString();
    const typecheck = await runLocalNodeCli(checkContext, "typescript", "tsc", [
      "-p", "tsconfig.json", "--noEmit", "--pretty", "false",
    ], { ...dependencies, phase: "check-typecheck", timeoutMs: remaining() });
    const tests = await runLocalNodeCli(checkContext, "vitest", "vitest", [
      "run",
      "--testTimeout=20000",
      "--reporter=json",
      `--outputFile=${reportPath}`,
    ], { ...dependencies, phase: "check-tests", timeoutMs: remaining() });
    const report = await readFile(reportPath);
    const completedAt = now().toISOString();
    remaining();
    requireCleanWorkflowProvidersSnapshot(
      await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
      initial,
    );
    return validateProviderVerificationCheckPreflight({
      candidate: initial.candidate,
      completedAt,
      externalConnections: 0,
      output: Buffer.concat([childOutput(typecheck), childOutput(tests)]),
      report,
      safeSnapshotId: initial.safeSnapshotId,
      safeSnapshotSha256: initial.safeSnapshotSha256,
      startedAt,
    }, initial);
  } finally {
    await rm(temporaryRoot, { force: true, recursive: true });
  }
}

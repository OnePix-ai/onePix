import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { runM5ABoundedProcess } from "./m5a/bounded-process.mjs";
import { isM5ACandidate, isM5ATimestamp } from "./m5a/evidence-schema.mjs";
import { snapshotEnvironment } from "./m5a/execution-context.mjs";
import {
  captureM5BRunnerSnapshot,
  createM5BRunnerContext,
  requireCleanM5BSnapshot,
  runM5BBoundedNodeCli,
} from "./m5b/runner.mjs";

const maximumCheckOutputBytes = 64 * 1_024 * 1_024;
const maximumCheckReportBytes = 128 * 1_024 * 1_024;
const checkDeadlineMs = 1_800_000;

function childOutput(run) {
  return Buffer.concat([
    Buffer.isBuffer(run?.result?.stdout) ? run.result.stdout : Buffer.alloc(0),
    Buffer.isBuffer(run?.result?.stderr) ? run.result.stderr : Buffer.alloc(0),
  ]);
}

export function createM5ECheckEnvironment(environment) {
  const captured = snapshotEnvironment(environment);
  return Object.freeze(Object.fromEntries(
    Object.entries(captured).filter(([name]) =>
      name !== "NODE_OPTIONS" && !name.startsWith("ONEPIX_M5A_"),
    ),
  ));
}

export function validateM5ECheckPreflight(value, snapshot) {
  const keys = [
    "candidate",
    "completedAt",
    "externalConnections",
    "output",
    "pythonOutput",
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
    !isM5ACandidate(value.candidate) ||
    value.candidate !== snapshot?.candidate ||
    value.safeSnapshotId !== snapshot?.safeSnapshotId ||
    value.safeSnapshotSha256 !== snapshot?.safeSnapshotSha256 ||
    !isM5ATimestamp(value.startedAt) ||
    !isM5ATimestamp(value.completedAt) ||
    Date.parse(value.startedAt) > Date.parse(value.completedAt) ||
    value.externalConnections !== 0 ||
    !Buffer.isBuffer(value.output) ||
    value.output.length < 1 ||
    value.output.length > maximumCheckOutputBytes ||
    !Buffer.isBuffer(value.pythonOutput) ||
    value.pythonOutput.length < 1 ||
    value.pythonOutput.length > maximumCheckOutputBytes ||
    !Buffer.isBuffer(value.report) ||
    value.report.length < 2 ||
    value.report.length > maximumCheckReportBytes
  ) {
    throw new TypeError(
      "M5E check preflight evidence is invalid or candidate-mismatched",
    );
  }
  return Object.freeze({
    ...value,
    output: Buffer.from(value.output),
    pythonOutput: Buffer.from(value.pythonOutput),
    report: Buffer.from(value.report),
  });
}

async function runUv(context, args, options) {
  const result = await (options.runBoundedProcess ?? runM5ABoundedProcess)(
    context.platform === "win32" ? "uv.exe" : "uv",
    args,
    {
      cwd: context.repositoryRoot,
      env: Object.freeze({ ...context.environment, UV_OFFLINE: "1" }),
      maxStderrBytes: 32 * 1_024 * 1_024,
      maxStdoutBytes: 64 * 1_024 * 1_024,
      maxTotalBytes: 64 * 1_024 * 1_024,
      timeoutMs: options.timeoutMs,
    },
  );
  if (result.code !== 0 || result.signal !== null) {
    throw new Error(
      `M5E ${options.phase} failed with exit ${result.code ?? result.signal}`,
    );
  }
  return Object.freeze({ result });
}

export async function runM5ECheckPreflight(dependencies = {}) {
  const context = await createM5BRunnerContext(dependencies);
  if (
    Object.hasOwn(context.environment, "NODE_OPTIONS") ||
    Object.keys(context.environment).some((name) => name.startsWith("ONEPIX_M5A_"))
  ) {
    throw new Error("M5E full check must run before the M5A root guard is installed");
  }
  const initial = requireCleanM5BSnapshot(
    await captureM5BRunnerSnapshot(context, dependencies),
  );
  const checkContext = Object.freeze({
    ...context,
    environment: createM5ECheckEnvironment(context.environment),
  });
  const runLocalNodeCli = dependencies.runLocalNodeCli ?? runM5BBoundedNodeCli;
  const phaseClock = dependencies.phaseClock ?? Date.now;
  const now = dependencies.now ?? (() => new Date());
  const deadlineAt = phaseClock() + checkDeadlineMs;
  const remaining = () => {
    const value = Math.ceil(deadlineAt - phaseClock());
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new Error("M5E check preflight deadline exceeded");
    }
    return value;
  };
  const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-m5e-check-"));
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
    const pythonRoot = resolve(
      dependencies.pythonEnvironmentRoot ??
        join(context.repositoryRoot, "..", "Pixelle-Video"),
    );
    const pythonTests = await runUv(checkContext, [
      "run", "--project", pythonRoot, "--no-sync", "pytest",
      "-c", join(context.repositoryRoot, "reference", "python", "pytest.ini"),
      join(context.repositoryRoot, "reference", "python", "tests", "characterization"),
      "-q",
    ], {
      ...dependencies,
      phase: "python-characterization",
      timeoutMs: remaining(),
    });
    const pythonRuff = await runUv(checkContext, [
      "run", "--project", pythonRoot, "--no-sync", "ruff", "check",
      join(context.repositoryRoot, "reference", "python", "tests"),
      join(context.repositoryRoot, "reference", "python", "scripts", "characterization"),
    ], {
      ...dependencies,
      phase: "python-ruff",
      timeoutMs: remaining(),
    });
    const completedAt = now().toISOString();
    remaining();
    requireCleanM5BSnapshot(
      await captureM5BRunnerSnapshot(context, dependencies),
      initial,
    );
    return validateM5ECheckPreflight({
      candidate: initial.candidate,
      completedAt,
      externalConnections: 0,
      output: Buffer.concat([childOutput(typecheck), childOutput(tests)]),
      pythonOutput: Buffer.concat([childOutput(pythonTests), childOutput(pythonRuff)]),
      report,
      safeSnapshotId: initial.safeSnapshotId,
      safeSnapshotSha256: initial.safeSnapshotSha256,
      startedAt,
    }, initial);
  } finally {
    await rm(temporaryRoot, { force: true, recursive: true });
  }
}

import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export const BATCH_CREATION_CHECK_PHASES = Object.freeze([
  phase("formatting", "git", ["diff", "--check"]),
  phase("typecheck", "pnpm", ["typecheck"]),
  phase("focused-vitest", "pnpm", [
    "vitest",
    "run",
    "packages/contracts/test/ipc.test.ts",
    "packages/contracts/test/utility.test.ts",
    "tests/contract/batch-creation-contracts.contract.test.ts",
    "packages/application/test/batch-create.test.ts",
    "packages/persistence/test/batch-summary-store.test.ts",
    "apps/desktop/test/utility-batch-service.test.ts",
    "apps/desktop/test/utility-runtime.test.ts",
    "apps/desktop/test/ipc-handlers.test.ts",
    "apps/desktop/test/preload-api.test.ts",
    "apps/desktop/test/renderer-root.test.ts",
    "apps/desktop/test/renderer-app.test.tsx",
    "apps/desktop/test/renderer-layout-runtime.test.ts",
    "apps/desktop/test/history-services.test.ts",
    "apps/desktop/test/history-workbench.test.tsx",
    "apps/desktop/test/utility-execution-mode.test.ts",
    "tests/contract/ipc.contract.test.ts",
    "tests/contract/standard-pipeline-boundaries.contract.test.ts",
    "tests/contract/batch-creation-check-runner.test.ts",
  ]),
  phase("build", "pnpm", ["build"]),
  phase("electron-e2e", "pnpm", [
    "playwright",
    "test",
    "tests/e2e/batch-create.electron.spec.ts",
    "tests/e2e/history-workbench.electron.spec.ts",
    "--workers=1",
  ]),
  phase("responsive-layout", "pnpm", ["test:renderer-layout"]),
  phase("production-scan", "pnpm", ["batch-creation:scan"]),
]);

const defaultRepositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const execFileAsync = promisify(execFile);

export async function runBatchCreationCheck(options = {}) {
  const repositoryRoot = resolve(options.repositoryRoot ?? defaultRepositoryRoot);
  const inspectCandidate = options.inspectCandidate ?? inspectGitCandidate;
  const candidateState = await inspectCandidate(repositoryRoot);
  const candidate = validCandidate(candidateState?.candidate);
  if (candidateState?.clean !== true) {
    throw new Error("Batch Creation check requires a clean committed candidate");
  }
  const evidencePath = resolve(
    options.evidencePath ?? resolve(
      repositoryRoot,
      "test-results",
      "batch-creation",
      candidate,
      "local",
      "check.json",
    ),
  );
  const now = options.now ?? (() => new Date());
  const run = options.run ?? runCommand;
  const startedAt = validDate(now()).toISOString();
  const phases = [];

  for (const definition of BATCH_CREATION_CHECK_PHASES) {
    const phaseStarted = validDate(now());
    const exitCode = normalizeExitCode(await run(
      definition.command,
      definition.args,
      repositoryRoot,
    ));
    const phaseCompleted = validDate(now());
    phases.push(Object.freeze({
      args: [...definition.args],
      command: definition.command,
      duration_ms: Math.max(0, phaseCompleted.getTime() - phaseStarted.getTime()),
      exit_code: exitCode,
      id: definition.id,
      status: exitCode === 0 ? "PASS" : "FAIL",
    }));
    if (exitCode !== 0) break;
  }

  const result = Object.freeze({
    candidate,
    check: "batch-creation",
    completed_at: validDate(now()).toISOString(),
    local_status:
      phases.length === BATCH_CREATION_CHECK_PHASES.length &&
      phases.every(({ status }) => status === "PASS")
        ? "LOCAL_PASS"
        : "LOCAL_FAIL",
    phases: Object.freeze(phases),
    schema_version: 1,
    started_at: startedAt,
  });
  await writeEvidence(evidencePath, result);
  return result;
}

function phase(id, command, args) {
  return Object.freeze({ args: Object.freeze(args), command, id });
}

async function inspectGitCandidate(repositoryRoot) {
  const commonOptions = {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1_024,
    windowsHide: true,
  };
  const [{ stdout: candidate }, { stdout: status }] = await Promise.all([
    execFileAsync("git", ["rev-parse", "--verify", "HEAD"], commonOptions),
    execFileAsync(
      "git",
      ["status", "--porcelain=v1", "--untracked-files=all"],
      commonOptions,
    ),
  ]);
  return Object.freeze({
    candidate: candidate.trim(),
    clean: status.trim().length === 0,
  });
}

async function runCommand(command, args, cwd) {
  const executable = process.platform === "win32" && command === "pnpm"
    ? "pnpm.cmd"
    : command;
  return new Promise((resolveExit) => {
    const child = spawn(executable, args, {
      cwd,
      env: process.env,
      shell: false,
      stdio: "inherit",
    });
    child.once("error", () => resolveExit(1));
    child.once("close", (code) => resolveExit(code ?? 1));
  });
}

function normalizeExitCode(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 255 ? value : 1;
}

function validCandidate(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{40}$/u.test(value)) {
    throw new TypeError("Batch Creation check candidate is invalid");
  }
  return value;
}

function validDate(value) {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new TypeError("Batch Creation check clock is invalid");
  }
  return value;
}

async function writeEvidence(path, value) {
  await mkdir(dirname(path), { mode: 0o700, recursive: true });
  const temporary = `${path}.${String(process.pid)}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

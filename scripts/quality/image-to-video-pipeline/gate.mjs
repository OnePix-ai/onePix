import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export const IMAGE_TO_VIDEO_PIPELINE_GATE_PHASES = Object.freeze([
  Object.freeze({
    args: Object.freeze(["diff", "--check"]),
    command: "git",
    id: "formatting",
  }),
  Object.freeze({ args: Object.freeze(["typecheck"]), command: "pnpm", id: "typecheck" }),
  Object.freeze({ args: Object.freeze(["test"]), command: "pnpm", id: "full-vitest" }),
  Object.freeze({
    args: Object.freeze(["image-to-video-pipeline:characterize"]),
    command: "pnpm",
    id: "characterization-repeats",
  }),
  Object.freeze({
    args: Object.freeze(["media:fixtures:check"]),
    command: "pnpm",
    id: "media-fixtures",
  }),
  Object.freeze({
    args: Object.freeze(["templates:check"]),
    command: "pnpm",
    id: "templates",
  }),
  Object.freeze({ args: Object.freeze(["build"]), command: "pnpm", id: "build" }),
  Object.freeze({ args: Object.freeze(["test:visual"]), command: "pnpm", id: "visual" }),
  Object.freeze({
    args: Object.freeze(["test:e2e"]),
    command: "pnpm",
    id: "electron-e2e",
  }),
  Object.freeze({
    args: Object.freeze(["package:current"]),
    command: "pnpm",
    id: "package-smoke",
  }),
  Object.freeze({
    args: Object.freeze(["scripts/run-image-to-video-pipeline-production-scan.mjs"]),
    command: "node",
    id: "production-scan",
  }),
  Object.freeze({ args: Object.freeze(["check"]), command: "pnpm", id: "pnpm-check" }),
]);

const defaultRepositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const execFileAsync = promisify(execFile);

export async function runImageToVideoPipelineGate(options = {}) {
  const repositoryRoot = resolve(options.repositoryRoot ?? defaultRepositoryRoot);
  const inspectCandidate = options.inspectCandidate ?? inspectGitCandidate;
  const candidateState = await inspectCandidate(repositoryRoot);
  const candidate = validCandidate(candidateState?.candidate);
  if (candidateState?.clean !== true) {
    throw new Error("Image-to-Video pipeline gate requires a clean committed candidate");
  }
  const evidencePath = resolve(
    options.evidencePath ?? resolve(
      repositoryRoot,
      "test-results",
      "image-to-video-pipeline",
      candidate,
      "local",
      "gate.json",
    ),
  );
  const now = options.now ?? (() => new Date());
  const run = options.run ?? runCommand;
  const startedAt = validDate(now()).toISOString();
  const phases = [];

  for (const phase of IMAGE_TO_VIDEO_PIPELINE_GATE_PHASES) {
    const phaseStarted = validDate(now());
    const exitCode = normalizeExitCode(await run(
      phase.command,
      phase.args,
      repositoryRoot,
    ));
    const phaseCompleted = validDate(now());
    phases.push(Object.freeze({
      args: [...phase.args],
      command: phase.command,
      duration_ms: Math.max(0, phaseCompleted.getTime() - phaseStarted.getTime()),
      exit_code: exitCode,
      id: phase.id,
      status: exitCode === 0 ? "PASS" : "FAIL",
    }));
    if (exitCode !== 0) break;
  }

  const result = Object.freeze({
    candidate,
    completed_at: validDate(now()).toISOString(),
    gate: "image-to-video-pipeline",
    local_status:
      phases.length === IMAGE_TO_VIDEO_PIPELINE_GATE_PHASES.length &&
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

async function inspectGitCandidate(repositoryRoot) {
  const commonOptions = {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024,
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
    throw new TypeError("Image-to-Video pipeline gate candidate is invalid");
  }
  return value;
}

function validDate(value) {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new TypeError("Image-to-Video pipeline gate clock is invalid");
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

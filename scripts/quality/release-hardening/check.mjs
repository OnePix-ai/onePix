import { execFile, spawn } from "node:child_process";
import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import { arch, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { writeCanonicalJsonAtomic } from "../../release/canonical-json.mjs";
import { parseLifecycleReport } from "./lifecycle-policy.mjs";
import { createLongRunReport } from "./long-run.mjs";
import { parsePerformanceReport } from "./performance-report.mjs";
import { parseRecoveryReport } from "./recovery-report.mjs";
import { createStartupReport } from "./startup.mjs";
import {
  createUpdateFixtureReport,
  parseUpdateFixtureReport,
  writeUpdateFixtureReport,
} from "./update-report.mjs";

const defaultRepositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const execFileAsync = promisify(execFile);
const PROCESS_EXIT_POLL_ATTEMPTS = 100;
const PROCESS_EXIT_POLL_MS = 100;

function phase(id, command, args) {
  return Object.freeze({ args: Object.freeze(args), command, id });
}

export const RELEASE_HARDENING_GATE_PHASES = Object.freeze([
  phase("formatting", "node", [
    "--import",
    "./scripts/register-typescript-relative-loader.mjs",
    "scripts/quality/release-hardening/check.mjs",
    "formatting",
  ]),
  phase("typecheck", "pnpm", ["typecheck"]),
  phase("release-contracts", "node", [
    "--import",
    "./scripts/register-typescript-relative-loader.mjs",
    "scripts/quality/release-hardening/check.mjs",
    "release-contracts",
  ]),
  phase("supply-chain", "pnpm", ["supply-chain:check"]),
  phase("update-fixture", "node", [
    "--import",
    "./scripts/register-typescript-relative-loader.mjs",
    "scripts/quality/release-hardening/check.mjs",
    "update-fixture",
  ]),
  phase("recovery-drills", "pnpm", ["release-hardening:recovery"]),
  phase("paired-performance", "pnpm", ["release-hardening:performance"]),
  phase("long-run-stability", "pnpm", ["release-hardening:stability"]),
  phase("build", "pnpm", ["build"]),
  phase("package-current", "node", [
    "--import",
    "./scripts/register-typescript-relative-loader.mjs",
    "scripts/quality/release-hardening/check.mjs",
    "package-current",
  ]),
  phase("lifecycle-current", "pnpm", ["release-hardening:lifecycle:current"]),
  phase("production-scan", "pnpm", ["release-hardening:scan"]),
]);

const exactPhaseIds = RELEASE_HARDENING_GATE_PHASES.map(({ id }) => id).join("\n");

function validCandidate(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{40}$/u.test(value)) {
    throw new TypeError("ReleaseHardening gate candidate is invalid");
  }
  return value;
}

function validDate(value) {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new TypeError("ReleaseHardening gate clock is invalid");
  }
  return value;
}

function validateDefinitions(value) {
  if (
    !Array.isArray(value) ||
    value.length !== RELEASE_HARDENING_GATE_PHASES.length ||
    value.map(({ id }) => id).join("\n") !== exactPhaseIds ||
    value.some(({ args, command, id }) =>
      typeof id !== "string" ||
      typeof command !== "string" ||
      !Array.isArray(args) ||
      args.some((argument) => typeof argument !== "string")
    )
  ) {
    throw new TypeError("ReleaseHardening gate phase order or definition is invalid");
  }
  return value;
}

async function inspectGitCandidate(repositoryRoot) {
  const options = {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024,
    windowsHide: true,
  };
  const [{ stdout: candidate }, { stdout: status }] = await Promise.all([
    execFileAsync("git", ["rev-parse", "--verify", "HEAD^{commit}"], options),
    execFileAsync(
      "git",
      ["status", "--porcelain=v1", "--untracked-files=all"],
      options,
    ),
  ]);
  return Object.freeze({
    candidate: candidate.trim(),
    clean: status.trim().length === 0,
  });
}

async function runCommand(command, args, cwd) {
  const executable = platform() === "win32" && command === "pnpm"
    ? "pnpm.cmd"
    : command;
  return new Promise((resolveExit) => {
    const child = spawn(executable, args, {
      cwd,
      env: process.env,
      shell: false,
      stdio: "inherit",
      windowsHide: true,
    });
    child.once("error", () => resolveExit(1));
    child.once("close", (code) => resolveExit(code ?? 1));
  });
}

function normalizeExitCode(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 255 ? value : 1;
}

const evidenceByPhase = Object.freeze({
  "lifecycle-current": ["lifecycle-current.json", parseLifecycleReport],
  "long-run-stability": ["stability.json", createLongRunReport],
  "package-current": ["startup.json", createStartupReport],
  "paired-performance": ["performance.json", parsePerformanceReport],
  "recovery-drills": ["recovery.json", parseRecoveryReport],
  "update-fixture": ["update-fixture.json", parseUpdateFixtureReport],
});

async function validatePhaseEvidence(definition, context) {
  const evidence = evidenceByPhase[definition.id];
  if (evidence === undefined) return;
  const path = join(
    context.repositoryRoot,
    "test-results",
    "release-hardening",
    context.candidate,
    "local",
    evidence[0],
  );
  const [source, metadata] = await Promise.all([
    readFile(path, "utf8"),
    stat(path),
  ]);
  if (metadata.mtimeMs + 1_000 < context.startedAt.getTime()) {
    throw new TypeError(`ReleaseHardening ${definition.id} evidence is stale`);
  }
  const parsed = evidence[1](JSON.parse(source));
  if (parsed.candidate_sha !== context.candidate) {
    throw new TypeError(`ReleaseHardening ${definition.id} evidence candidate is invalid`);
  }
}

async function inspectProcesses(repositoryRoot) {
  if (platform() === "win32") {
    const script = [
      "$ErrorActionPreference='Stop'",
      "$root=$env:ONEPIX_REPOSITORY_ROOT",
      "Get-CimInstance Win32_Process | Where-Object {",
      "  $_.ProcessId -ne $PID -and ($_.CommandLine -like \"*$root*\") -and",
      "  ($_.Name -match 'onePix|electron|ffmpeg|ffprobe|playwright|vite')",
      "} | ForEach-Object { \"$($_.ProcessId) $($_.Name) $($_.CommandLine)\" }",
    ].join("; ");
    const { stdout } = await execFileAsync(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        encoding: "utf8",
        env: { ...process.env, ONEPIX_REPOSITORY_ROOT: repositoryRoot },
        maxBuffer: 1024 * 1024,
      },
    );
    return stdout.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  }
  const { stdout } = await execFileAsync("/bin/ps", ["-axo", "pid=,command="], {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout.split(/\r?\n/u).filter((line) =>
    isReleaseHardeningOwnedProcessLine(line, repositoryRoot)
  );
}

export function isReleaseHardeningOwnedProcessLine(line, repositoryRoot) {
  return line.includes(repositoryRoot) &&
    /(?:onePix|Electron)(?:\.app| Helper)|electron-vite|ffmpeg|ffprobe|playwright|vite(?:\s|$)|fixture-server|hdiutil/iu
      .test(line) &&
    !line.includes("scripts/quality/release-hardening/check.mjs");
}

async function waitForProcessExit(repositoryRoot, inspect, delay) {
  let leaks = [];
  for (let attempt = 0; attempt <= PROCESS_EXIT_POLL_ATTEMPTS; attempt += 1) {
    leaks = await inspect(repositoryRoot);
    if (!Array.isArray(leaks)) {
      throw new Error("ReleaseHardening gate process inspection is invalid");
    }
    if (leaks.length === 0) return;
    if (attempt < PROCESS_EXIT_POLL_ATTEMPTS) {
      await delay(PROCESS_EXIT_POLL_MS);
    }
  }
  throw new Error("ReleaseHardening gate detected a process leak after local verification");
}

export async function runReleaseHardeningGate(options = {}) {
  const repositoryRoot = resolve(options.repositoryRoot ?? defaultRepositoryRoot);
  const phaseDefinitions = validateDefinitions(options.phaseDefinitions ?? RELEASE_HARDENING_GATE_PHASES);
  const inspectCandidate = options.inspectCandidate ?? inspectGitCandidate;
  const initial = await inspectCandidate(repositoryRoot);
  const candidate = validCandidate(initial?.candidate);
  if (initial?.clean !== true) {
    throw new Error("ReleaseHardening gate requires a clean committed candidate");
  }
  const now = options.now ?? (() => new Date());
  const startedAt = validDate(now());
  const run = options.run ?? runCommand;
  const validateEvidence = options.validatePhaseEvidence ?? validatePhaseEvidence;
  const phases = [];

  for (const definition of phaseDefinitions) {
    const exitCode = normalizeExitCode(await run(
      definition.command,
      definition.args,
      repositoryRoot,
    ));
    const status = exitCode === 0 ? "PASS" : "FAIL";
    phases.push(Object.freeze({ phase: definition.id, status }));
    if (status === "FAIL") break;
    await validateEvidence(definition, {
      candidate,
      repositoryRoot,
      startedAt,
    });
  }

  const complete = phases.length === phaseDefinitions.length &&
    phases.every(({ status }) => status === "PASS");
  if (complete) {
    const final = await inspectCandidate(repositoryRoot);
    if (final?.clean !== true || final.candidate !== candidate) {
      throw new Error("ReleaseHardening gate candidate changed or became dirty during verification");
    }
    await waitForProcessExit(
      repositoryRoot,
      options.inspectProcesses ?? inspectProcesses,
      options.delay ?? ((milliseconds) => new Promise((resolveDelay) =>
        setTimeout(resolveDelay, milliseconds)
      )),
    );
    const afterProcessExit = await inspectCandidate(repositoryRoot);
    if (afterProcessExit?.clean !== true || afterProcessExit.candidate !== candidate) {
      throw new Error("ReleaseHardening gate candidate changed or became dirty during verification");
    }
  }

  const result = Object.freeze({
    candidate_sha: candidate,
    local_status: complete ? "LOCAL_PASS" : "LOCAL_FAIL",
    phases: Object.freeze(phases),
    schema_version: 1,
    trusted_status: "TRUSTED_DEFERRED",
  });
  const evidencePath = resolve(
    options.evidencePath ?? join(
      repositoryRoot,
      "test-results",
      "release-hardening",
      candidate,
      "local",
      "gate.json",
    ),
  );
  await mkdir(dirname(evidencePath), { mode: 0o700, recursive: true });
  await (options.writeEvidence ?? writeCanonicalJsonAtomic)(
    evidencePath,
    result,
    { prefix: ".onepix-release-hardening-gate-" },
  );
  return result;
}

async function runCommands(commands) {
  for (const [command, args] of commands) {
    const code = await runCommand(command, args, defaultRepositoryRoot);
    if (code !== 0) process.exitCode = code;
    if (code !== 0) return;
  }
}

function currentRuntimeTarget() {
  const hostPlatform = platform();
  const hostArchitecture = arch();
  if (hostPlatform === "darwin" && hostArchitecture === "x64") return "darwin-x64";
  if (hostPlatform === "darwin" && hostArchitecture === "arm64") return "darwin-arm64";
  if (hostPlatform === "win32" && hostArchitecture === "x64") return "win32-x64";
  throw new TypeError("ReleaseHardening update fixture host target is unsupported");
}

export async function runReleaseHardeningUpdateFixturePhase(options = {}) {
  const repositoryRoot = resolve(options.repositoryRoot ?? defaultRepositoryRoot);
  const inspectCandidate = options.inspectCandidate ?? inspectGitCandidate;
  const initial = await inspectCandidate(repositoryRoot);
  const candidate = validCandidate(initial?.candidate);
  if (initial?.clean !== true) {
    throw new TypeError("ReleaseHardening update fixture requires a clean committed candidate");
  }
  const definitions = [
    ["integration", "pnpm", [
      "vitest",
      "run",
      "tests/integration/update-fixture.test.ts",
    ]],
    ["renderer", "pnpm", [
      "playwright",
      "test",
      "tests/e2e/update-settings.electron.spec.ts",
      "--workers=1",
    ]],
  ];
  const phases = [];
  const run = options.run ?? runCommand;
  for (const [phaseId, command, args] of definitions) {
    const code = normalizeExitCode(await run(command, args, repositoryRoot));
    if (code !== 0) {
      throw new Error(`ReleaseHardening update fixture ${phaseId} phase failed with exit code ${code}`);
    }
    phases.push({ phase: phaseId, status: "PASS" });
  }
  const final = await inspectCandidate(repositoryRoot);
  if (final?.clean !== true || final.candidate !== candidate) {
    throw new TypeError("ReleaseHardening update fixture candidate changed during verification");
  }
  const report = createUpdateFixtureReport({
    candidate_sha: candidate,
    external_request_count: 0,
    fixture_transport: "loopback_https",
    paid_operation_count: 0,
    phases,
    runtime_target: options.runtimeTarget ?? currentRuntimeTarget(),
  });
  const outputPath = resolve(options.outputPath ?? join(
    repositoryRoot,
    "test-results",
    "release-hardening",
    candidate,
    "local",
    "update-fixture.json",
  ));
  await (options.writeEvidence ?? writeUpdateFixtureReport)(outputPath, report);
  return report;
}

function compareUtf8(left, right) {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

async function matchingFiles(repositoryRoot, directory, pattern) {
  const entries = await readdir(join(repositoryRoot, directory), {
    withFileTypes: true,
  });
  return entries
    .filter((entry) => entry.isFile() && !entry.isSymbolicLink() && pattern.test(entry.name))
    .map((entry) => `${directory}/${entry.name}`)
    .sort(compareUtf8);
}

export async function resolveReleaseHardeningContractPaths(repositoryRoot) {
  const [contracts, desktopUpdates] = await Promise.all([
    matchingFiles(repositoryRoot, "tests/contract", /^release-hardening-.*\.test\.ts$/u),
    matchingFiles(
      repositoryRoot,
      "apps/desktop/test",
      /update.*\.test\.tsx?$/u,
    ),
  ]);
  if (contracts.length === 0 || desktopUpdates.length === 0) {
    throw new TypeError("ReleaseHardening release contract inventory is incomplete");
  }
  return Object.freeze([
    "packages/release/test",
    ...contracts,
    ...desktopUpdates,
  ]);
}

async function runSubcommand(command) {
  if (command === "formatting") {
    await runCommands([
      ["git", ["diff", "--check"]],
      ["pnpm", ["templates:check"]],
      ["pnpm", ["workflow:compile:check"]],
      ["pnpm", ["workflow:import:check"]],
      ["pnpm", ["media:fixtures:check"]],
      ["pnpm", ["supply-chain:check"]],
    ]);
    return;
  }
  if (command === "update-fixture") {
    await runReleaseHardeningUpdateFixturePhase();
    return;
  }
  if (command === "release-contracts") {
    await runCommands([
      ["pnpm", [
        "vitest",
        "run",
        ...await resolveReleaseHardeningContractPaths(defaultRepositoryRoot),
      ]],
    ]);
    return;
  }
  if (command === "package-current") {
    await runCommands([
      ["pnpm", ["package:current"]],
      ["node", ["scripts/quality/release-hardening/startup.mjs"]],
    ]);
    return;
  }
  throw new TypeError(
    "Usage: check.mjs formatting | release-contracts | update-fixture | package-current",
  );
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runSubcommand(process.argv[2]).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}

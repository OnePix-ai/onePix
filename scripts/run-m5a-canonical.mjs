import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { arch as hostArch, platform as hostPlatform } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  resolvePnpmInvocation,
  runWithM5ANetworkAudit,
} from "./m5a-network-guard.mjs";

const repositoryRootDefault = dirname(dirname(fileURLToPath(import.meta.url)));

export const M5A_CANONICAL_COMMANDS = Object.freeze([
  Object.freeze(["pnpm", Object.freeze(["test:m5a"])]),
  Object.freeze(["pnpm", Object.freeze(["test:m5a:coverage"])]),
  Object.freeze([
    "pnpm",
    Object.freeze(["vitest", "run", "tests/integration/standard-provider.test.ts"]),
  ]),
  Object.freeze([
    "pnpm",
    Object.freeze(["vitest", "run", "apps/desktop/test/renderer-app.test.tsx"]),
  ]),
  Object.freeze([
    "pnpm",
    Object.freeze(["vitest", "run", "--config", "vitest.renderer-layout.config.ts"]),
  ]),
  Object.freeze(["pnpm", Object.freeze(["--filter", "@onepix/desktop", "build"])]),
  Object.freeze([
    "pnpm",
    Object.freeze(["playwright", "test", "tests/e2e/provider-settings.electron.spec.ts"]),
  ]),
]);

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function commandSha256(executable, args) {
  return sha256(JSON.stringify([executable, args]));
}

export function canonicalCommandSetSha256() {
  return sha256(JSON.stringify(M5A_CANONICAL_COMMANDS));
}

export function safeSnapshotIdentity(indexBytes) {
  const digest = sha256(indexBytes);
  return {
    safeSnapshotId: `m5a_safe_snapshot_${digest}`,
    safeSnapshotSha256: digest,
  };
}

export function normalizeColorEnvironment(environment) {
  const normalized = { ...environment };
  if (
    typeof normalized.FORCE_COLOR === "string" &&
    normalized.FORCE_COLOR !== ""
  ) {
    delete normalized.NO_COLOR;
  }
  return normalized;
}

function spawnCapture(executable, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => {
        output += chunk;
        if (options.forward !== false) process.stdout.write(chunk);
      });
    }
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal !== null) {
        resolve({
          exitCode: 1,
          output: `${output}\nProcess terminated by ${signal}\n`,
        });
        return;
      }
      resolve({ exitCode: code ?? 1, output });
    });
  });
}

async function defaultGit(repositoryRoot, args) {
  const result = await spawnCapture("git", args, {
    cwd: repositoryRoot,
    env: process.env,
    forward: false,
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed`);
  }
  return result.output.trim();
}

async function defaultVersions(platform) {
  const invocation = resolvePnpmInvocation(["--version"], { platform });
  const result = await spawnCapture(invocation.executable, invocation.args, {
    env: process.env,
    forward: false,
  });
  if (result.exitCode !== 0) {
    throw new Error("Unable to read pnpm version");
  }
  return { node: process.version, pnpm: result.output.trim() };
}

export async function writeJsonAtomic(path, value) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(temporary, `${JSON.stringify(value)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function writeTextAtomic(path, value) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(temporary, value, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function requireCandidate(git, candidate) {
  if (await git(["rev-parse", "HEAD"]) !== candidate) {
    throw new Error("M5A candidate changed while canonical gate was running");
  }
}

async function requireCleanWorktree(git) {
  if (await git(["status", "--porcelain", "--untracked-files=no"]) !== "") {
    throw new Error("M5A canonical gate rejects a dirty tracked worktree");
  }
}

function commandText(executable, args) {
  return [executable, ...args].join(" ");
}

export async function runM5ACanonical(options = {}, dependencies = {}) {
  const repositoryRoot = options.repositoryRoot ?? repositoryRootDefault;
  const platform = dependencies.platform ?? hostPlatform();
  const architecture = dependencies.architecture ?? hostArch();
  const clock = dependencies.clock ?? { now: () => new Date() };
  const git = dependencies.git ?? ((args) => defaultGit(repositoryRoot, args));
  const execute = dependencies.execute ?? spawnCapture;
  const candidate = await git(["rev-parse", "HEAD"]);
  if (!/^[a-f0-9]{40}$/u.test(candidate)) {
    throw new Error("M5A candidate is not a full Git commit");
  }
  await requireCleanWorktree(git);
  const expectedCandidate = options.expectedCandidate ?? candidate;
  if (candidate !== expectedCandidate) {
    throw new Error("M5A canonical candidate does not match the requested candidate");
  }
  const indexBytes = await git(["ls-files", "-s"]);
  const snapshot = safeSnapshotIdentity(indexBytes);
  const versions = dependencies.versions?.() ?? await defaultVersions(platform);
  const repeatAttempt = options.repeatAttempt;
  if (
    repeatAttempt !== undefined &&
    (!Number.isSafeInteger(repeatAttempt) || repeatAttempt < 1 || repeatAttempt > 20)
  ) {
    throw new TypeError("M5A repeat attempt must be between 1 and 20");
  }
  const runId = options.runId ?? `m5a-${randomUUID()}`;
  const localRoot = join(
    options.evidenceRoot ?? repositoryRoot,
    "test-results",
    "m5a",
    candidate,
    "local",
  );
  const resultPath = join(
    localRoot,
    repeatAttempt === undefined
      ? "canonical.json"
      : `attempt-${String(repeatAttempt).padStart(2, "0")}.json`,
  );
  await rm(resultPath, { force: true });
  const runDirectory = join(localRoot, "runs", runId);
  await rm(runDirectory, { force: true, recursive: true });
  await mkdir(runDirectory, { recursive: true });

  const startedAt = clock.now().toISOString();
  const commands = [];
  const evidence = [];
  for (const [index, [executable, args]] of M5A_CANONICAL_COMMANDS.entries()) {
    await requireCandidate(git, candidate);
    await requireCleanWorktree(git);
    const commandStartedAt = clock.now().toISOString();
    const invocation = resolvePnpmInvocation(args, {
      ...dependencies,
      platform,
    });
    const environment = normalizeColorEnvironment(
      dependencies.env ?? process.env,
    );
    const auditPath = join(
      runDirectory,
      `command-${String(index + 1).padStart(2, "0")}.network.jsonl`,
    );
    const { audit, value: result } = await runWithM5ANetworkAudit(
      (env) => execute(invocation.executable, invocation.args, {
        cwd: repositoryRoot,
        env,
        forward: true,
      }),
      {
        auditPath,
        env: environment,
        ...(dependencies.networkAudit ?? {}),
      },
    );
    const commandCompletedAt = clock.now().toISOString();
    const logName = `command-${String(index + 1).padStart(2, "0")}.log`;
    const logText = `$ ${commandText(executable, args)}\n${result.output}`;
    const logPath = join(runDirectory, logName);
    await writeTextAtomic(logPath, logText);
    const relativePath = [
      "test-results",
      "m5a",
      candidate,
      "local",
      "runs",
      runId,
      logName,
    ].join("/");
    const outputSha256 = sha256(logText);
    commands.push({
      args,
      commandSha256: commandSha256(executable, args),
      completedAt: commandCompletedAt,
      executable,
      exitCode: result.exitCode,
      externalConnections: audit.externalConnections,
      loopbackConnections: audit.loopbackConnections,
      outputSha256,
      startedAt: commandStartedAt,
    });
    evidence.push({ path: relativePath, sha256: outputSha256 });
    if (result.exitCode !== 0) {
      throw new Error(
        `M5A canonical command ${index + 1} failed with exit ${result.exitCode}`,
      );
    }
    await requireCandidate(git, candidate);
    await requireCleanWorktree(git);
  }

  const record = {
    architecture,
    candidate,
    canonicalCommandSetSha256: canonicalCommandSetSha256(),
    commands,
    completedAt: clock.now().toISOString(),
    dirty: false,
    evidence,
    nodeVersion: versions.node,
    platform,
    pnpmVersion: versions.pnpm,
    runId,
    safeSnapshotId: snapshot.safeSnapshotId,
    safeSnapshotSha256: snapshot.safeSnapshotSha256,
    schemaVersion: 1,
    startedAt,
    status: "PASS",
    ...(repeatAttempt === undefined ? {} : { repeatAttempt }),
  };
  await requireCandidate(git, candidate);
  await requireCleanWorktree(git);
  await writeJsonAtomic(resultPath, record);
  await requireCandidate(git, candidate);
  await requireCleanWorktree(git);
  return record;
}

export function parseCanonicalArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (value === "--expected-candidate") {
      options.expectedCandidate = args[++index];
      continue;
    }
    if (value === "--repeat-attempt") {
      options.repeatAttempt = Number(args[++index]);
      continue;
    }
    if (value === "--run-id") {
      options.runId = args[++index];
      continue;
    }
    throw new TypeError(`Unknown M5A canonical argument: ${value}`);
  }
  return options;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runM5ACanonical(parseCanonicalArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

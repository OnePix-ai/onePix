import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import {
  arch as hostArch,
  platform as hostPlatform,
} from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import {
  resolvePnpmInvocation,
  runWithStandardPipelineNetworkAudit,
} from "./quality/standard-pipeline/process.mjs";
import {
  assertStandardPipelineCompatibilityIdentity,
  readStandardPipelineCompatibilityIdentity,
} from "./quality/standard-pipeline/compatibility.mjs";

const defaultRepositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));

export const STANDARD_PIPELINE_CANONICAL_COMMANDS = Object.freeze([
  Object.freeze({
    args: Object.freeze(["test:compatibility"]),
    executable: "pnpm",
    id: "compatibility-contracts",
  }),
  Object.freeze({
    args: Object.freeze(["test:standard-pipeline"]),
    executable: "pnpm",
    id: "standard-pipeline-tests",
  }),
  Object.freeze({
    args: Object.freeze(["test:standard-pipeline:coverage"]),
    executable: "pnpm",
    id: "standard-pipeline-coverage",
  }),
  Object.freeze({
    args: Object.freeze([
      "exec",
      "vitest",
      "run",
      "tests/integration/standard-media.test.ts",
    ]),
    executable: "pnpm",
    id: "real-media",
  }),
  Object.freeze({
    args: Object.freeze([
      "exec",
      "playwright",
      "test",
      "tests/e2e/quick-create.electron.spec.ts",
    ]),
    executable: "pnpm",
    id: "quick-create-e2e",
  }),
]);

function hash(value, algorithm = "sha256") {
  return createHash(algorithm).update(value).digest("hex");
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
  const pnpm = resolvePnpmInvocation(["--version"], { platform });
  const result = await spawnCapture(
    pnpm.executable,
    pnpm.args,
    { env: process.env, forward: false },
  );
  if (result.exitCode !== 0) throw new Error("Unable to read pnpm version");
  return {
    node: process.version,
    pnpm: result.output.trim(),
  };
}

function commandText(command) {
  return [command.executable, ...command.args].join(" ");
}

function evidenceName(commandIndex) {
  return `command-${String(commandIndex + 1).padStart(2, "0")}.log`;
}

export async function writeJsonAtomic(path, value, operations = {}) {
  const temporary = join(
    dirname(path),
    `.${basename(path)}.${randomUUID()}.tmp`,
  );
  const write = operations.writeFile ?? writeFile;
  const move = operations.rename ?? rename;
  try {
    await write(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await operations.beforeRename?.();
    await move(temporary, path);
  } finally {
    await (operations.remove ?? rm)(temporary, { force: true });
  }
}

async function writeTextAtomic(path, value) {
  const temporary = join(
    dirname(path),
    `.${basename(path)}.${randomUUID()}.tmp`,
  );
  await writeFile(temporary, value, "utf8");
  await rename(temporary, path);
}

async function requireCandidate(git, expected) {
  const current = await git(["rev-parse", "HEAD"]);
  if (current !== expected) {
    throw new Error(`Standard pipeline candidate changed from ${expected} to ${current}`);
  }
}

async function requireCleanWorktree(git) {
  const dirty = await git([
    "status",
    "--porcelain",
    "--untracked-files=no",
  ]);
  if (dirty !== "") {
    throw new Error(
      "Standard pipeline tracked worktree became dirty while canonical gate was running",
    );
  }
}

export async function runStandardPipelineCanonical(options = {}, dependencies = {}) {
  const repositoryRoot =
    dependencies.repositoryRoot ?? defaultRepositoryRoot;
  const platform = dependencies.platform ?? hostPlatform();
  const architecture = dependencies.arch ?? hostArch();
  const git = dependencies.git ??
    ((args) => defaultGit(repositoryRoot, args));
  const clock = dependencies.clock ?? { now: () => new Date() };
  const runId = options.runId ?? dependencies.runId?.() ?? randomUUID();
  if (!/^[a-zA-Z0-9._-]{8,128}$/u.test(runId)) {
    throw new TypeError("Standard pipeline canonical run ID is invalid");
  }
  const execute = dependencies.execute ??
    ((executable, args, runOptions) =>
      spawnCapture(executable, args, {
        cwd: repositoryRoot,
        env: runOptions.env,
      }));
  const candidate = await git(["rev-parse", "HEAD"]);
  if (!/^[a-f0-9]{40}$/u.test(candidate)) {
    throw new Error("Standard pipeline candidate is not a full Git commit");
  }
  const evidenceDirectory = join(
    repositoryRoot,
    "test-results",
    "standard-pipeline",
    candidate,
    "local",
  );
  const resultName = options.repeatAttempt === undefined
    ? "canonical.json"
    : `attempt-${String(options.repeatAttempt).padStart(2, "0")}.json`;
  const resultPath = join(evidenceDirectory, resultName);
  await mkdir(evidenceDirectory, { recursive: true });
  await rm(resultPath, { force: true });
  const dirty = await git(["status", "--porcelain", "--untracked-files=no"]);
  if (dirty !== "" && options.allowDirty !== true) {
    throw new Error("Standard pipeline canonical gate rejects a dirty tracked worktree");
  }
  const startedAt = clock.now().toISOString();
  const [versions, compatibility] = await Promise.all([
    dependencies.versions?.() ?? defaultVersions(platform),
    dependencies.compatibilityIdentity?.() ??
      readStandardPipelineCompatibilityIdentity(repositoryRoot),
  ]);
  assertStandardPipelineCompatibilityIdentity(compatibility);

  const runDirectory = join(evidenceDirectory, "runs", runId);
  await mkdir(dirname(runDirectory), { recursive: true });
  await mkdir(runDirectory);
  const commandRecords = [];
  const evidence = [];
  let status = "PASS";

  for (const [index, command] of STANDARD_PIPELINE_CANONICAL_COMMANDS.entries()) {
    await requireCandidate(git, candidate);
    const commandStartedAt = clock.now().toISOString();
    const invocation = dependencies.pnpmInvocation?.(command.args) ??
      resolvePnpmInvocation(command.args, { platform });
    const env = {
      ...process.env,
      ...(command.id === "quick-create-e2e"
        ? { ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES: "1" }
        : {}),
    };
    let result;
    let networkAudit;
    try {
      const audited = await runWithStandardPipelineNetworkAudit(
        (auditedEnv) => execute(
          invocation.executable,
          invocation.args,
          { env: auditedEnv, shell: false },
        ),
        {
          auditPath: join(
            runDirectory,
            `command-${String(index + 1).padStart(2, "0")}.audit.jsonl`,
          ),
          env,
          prepareAudit: dependencies.prepareAudit,
          readAudit: dependencies.readAudit,
          removeAudit: dependencies.removeAudit,
        },
      );
      result = audited.value;
      networkAudit = audited.audit;
    } catch (error) {
      result = {
        exitCode: 1,
        output: error instanceof Error ? `${error.message}\n` : "Command failed\n",
      };
    }
    await requireCandidate(git, candidate);
    if (options.allowDirty !== true) await requireCleanWorktree(git);
    const output = result.output;
    const logName = evidenceName(index);
    const logPath = join(runDirectory, logName);
    const logText = `$ ${commandText(command)}\n${output}`;
    await writeTextAtomic(logPath, logText);
    const outputSha256 = hash(logText);
    commandRecords.push({
      completedAt: clock.now().toISOString(),
      exitCode: result.exitCode,
      id: command.id,
      ...(networkAudit === undefined
        ? {}
        : {
          externalIoAttempts: networkAudit.attempts,
          networkDenialReadyProcesses: networkAudit.readyProcesses,
        }),
      outputSha256,
      startedAt: commandStartedAt,
    });
    evidence.push({
      path: relative(repositoryRoot, logPath).replaceAll("\\", "/"),
      sha256: outputSha256,
    });
    if (result.exitCode !== 0) {
      status = "FAIL";
      break;
    }
  }

  const completedAt = clock.now().toISOString();
  const result = {
    architecture,
    candidate,
    commands: commandRecords,
    completedAt,
    dirtyDevelopmentOverride: options.allowDirty === true,
    evidence,
    compatibility,
    lane: "local",
    nodeVersion: versions.node,
    packaged: false,
    platform,
    pnpmVersion: versions.pnpm,
    runId,
    ...(options.repeatAttempt === undefined
      ? {}
      : { repeatAttempt: options.repeatAttempt }),
    schemaVersion: 2,
    startedAt,
    status,
    trusted: false,
  };
  await writeJsonAtomic(resultPath, result, {
    beforeRename: async () => {
      await requireCandidate(git, candidate);
      if (options.allowDirty !== true) await requireCleanWorktree(git);
    },
  });
  return result;
}

export function parseCanonicalArgs(args) {
  let allowDirty = false;
  let repeatAttempt;
  let runId;
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (value === "--" && index === 0) {
      continue;
    }
    if (value === "--allow-dirty") {
      allowDirty = true;
      continue;
    }
    if (value === "--repeat-attempt") {
      const raw = args[index + 1];
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 20) {
        throw new TypeError("Standard pipeline repeat attempt must be between 1 and 20");
      }
      repeatAttempt = parsed;
      index += 1;
      continue;
    }
    if (value === "--run-id") {
      runId = args[index + 1];
      if (runId === undefined || !/^[a-zA-Z0-9._-]{8,128}$/u.test(runId)) {
        throw new TypeError("Standard pipeline canonical run ID is invalid");
      }
      index += 1;
      continue;
    }
    throw new TypeError(`Unknown Standard pipeline canonical argument: ${value}`);
  }
  return {
    allowDirty,
    repeatAttempt,
    ...(runId === undefined ? {} : { runId }),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await runStandardPipelineCanonical(parseCanonicalArgs(process.argv.slice(2)));
    process.exitCode = result.status === "PASS" ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

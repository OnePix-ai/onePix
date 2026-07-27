import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import {
  arch as hostArch,
  platform as hostPlatform,
  tmpdir,
} from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import {
  resolvePnpmInvocation,
  runWithM4NetworkAudit,
} from "./m4-process.mjs";

const PINNED_PYTHON_COMMIT = "848b054e4fae40dabc62ec58e960b573e83793ac";
const defaultRepositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const defaultPythonEnvironmentRoot = join(
  defaultRepositoryRoot,
  "..",
  "Pixelle-Video",
);
const defaultPythonReferenceRoot =
  "/private/tmp/pixelle-reference-848b-20260726";

export const M4_CANONICAL_COMMANDS = Object.freeze([
  Object.freeze({
    args: Object.freeze([
      "run",
      "--project",
      "$PYTHON_ENV",
      "--no-sync",
      "pytest",
      "-c",
      "$REPOSITORY/reference/python/pytest.ini",
      "$REPOSITORY/reference/python/tests/characterization",
      "-q",
    ]),
    executable: "uv",
    id: "python-characterization",
  }),
  Object.freeze({
    args: Object.freeze([
      "run",
      "--project",
      "$PYTHON_ENV",
      "--no-sync",
      "ruff",
      "check",
      "$REPOSITORY/reference/python/tests",
      "$REPOSITORY/reference/python/scripts/characterization",
    ]),
    executable: "uv",
    id: "python-ruff",
  }),
  Object.freeze({
    args: Object.freeze(["test:m4"]),
    executable: "pnpm",
    id: "m4-tests",
  }),
  Object.freeze({
    args: Object.freeze(["test:m4:coverage"]),
    executable: "pnpm",
    id: "m4-coverage",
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

function commandExecutable(value, platform) {
  if (platform !== "win32") return value;
  if (value === "uv") return "uv.exe";
  return value;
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

function expand(value, paths) {
  return value
    .replaceAll("$REPOSITORY", paths.repositoryRoot)
    .replaceAll("$PYTHON_ENV", paths.pythonEnvironmentRoot)
    .replaceAll("$PYTHON_REFERENCE", paths.pythonReferenceRoot);
}

function sanitizeOutput(value, paths) {
  return value
    .replaceAll(paths.pythonReferenceRoot, "$PYTHON_REFERENCE")
    .replaceAll(paths.pythonEnvironmentRoot, "$PYTHON_ENV")
    .replaceAll(paths.repositoryRoot, "$REPOSITORY");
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

async function defaultGoldenIdentity(repositoryRoot) {
  const fixture = await readFile(
    join(
      repositoryRoot,
      "reference",
      "python",
      "tests",
      "fixtures",
      "scenarios.json",
    ),
  );
  const index = await readFile(
    join(
      repositoryRoot,
      "reference",
      "python",
      "tests",
      "golden",
      "reference",
      "manifest.json",
    ),
  );
  return {
    fixtureCatalogSha256: hash(fixture),
    goldenIndexSha256: hash(index),
  };
}

function gitBlobHash(bytes) {
  return hash(
    Buffer.concat([
      Buffer.from(`blob ${bytes.length}\0`, "utf8"),
      bytes,
    ]),
    "sha1",
  );
}

async function snapshotEntries(root, prefix = "") {
  const entries = [];
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      entries.push(...await snapshotEntries(root, path));
      continue;
    }
    const stats = await lstat(join(root, path));
    if (stats.isSymbolicLink()) {
      entries.push({ mode: "120000", path });
    } else if (stats.isFile()) {
      entries.push({
        mode: (stats.mode & 0o111) === 0 ? "100644" : "100755",
        path,
      });
    } else {
      throw new Error(`Pinned Python snapshot has unsupported path: ${path}`);
    }
  }
  return entries.sort((left, right) => left.path.localeCompare(right.path));
}

function snapshotModesMatch(actual, expected, platform) {
  if (actual === expected) return true;
  return platform === "win32" &&
    (actual === "100644" || actual === "100755") &&
    (expected === "100644" || expected === "100755");
}

export async function verifyPythonSnapshot(root, treeOutput, options = {}) {
  const platform = options.platform ?? hostPlatform();
  const expectedEntries = treeOutput.split("\0").filter(Boolean).map((entry) => {
    const match = /^(\d{6}) blob ([a-f0-9]{40})\t(.+)$/u.exec(entry);
    if (match === null) {
      throw new Error(`Pinned Python tree has unsupported entry: ${entry}`);
    }
    return { mode: match[1], expected: match[2], path: match[3] };
  }).sort((left, right) => left.path.localeCompare(right.path));
  const actualEntries = await snapshotEntries(root);
  const expectedByPath = new Map(expectedEntries.map((entry) => [entry.path, entry]));
  const actualByPath = new Map(actualEntries.map((entry) => [entry.path, entry]));
  for (const actual of actualEntries) {
    const expected = expectedByPath.get(actual.path);
    if (expected === undefined) {
      throw new Error(`Pinned Python snapshot has unexpected path: ${actual.path}`);
    }
    if (!snapshotModesMatch(actual.mode, expected.mode, platform)) {
      throw new Error(`Pinned Python snapshot mode differs at ${actual.path}`);
    }
  }
  for (const expected of expectedEntries) {
    if (!actualByPath.has(expected.path)) {
      throw new Error(`Pinned Python snapshot is missing path: ${expected.path}`);
    }
  }
  const identity = [];
  for (const { mode, expected, path } of expectedEntries) {
    const absolute = join(root, path);
    const bytes = mode === "120000"
      ? Buffer.from(await readlink(absolute), "utf8")
      : await readFile(absolute);
    if (gitBlobHash(bytes) !== expected) {
      throw new Error(`Pinned Python snapshot differs at ${path}`);
    }
    identity.push(`${path}\0${expected}`);
  }
  if (identity.length === 0) {
    throw new Error("Pinned Python snapshot has no verified files");
  }
  return identity;
}

async function archivePythonReference(paths, targetRoot, temporaryRoot) {
  const archivePath = join(temporaryRoot, "reference.tar");
  const archived = await spawnCapture(
    "git",
    [
      "-C",
      paths.pythonEnvironmentRoot,
      "archive",
      "--format=tar",
      `--output=${archivePath}`,
      PINNED_PYTHON_COMMIT,
    ],
    { env: process.env, forward: false },
  );
  if (archived.exitCode !== 0) {
    throw new Error("Unable to archive the pinned Python commit");
  }
  const extracted = await spawnCapture(
    "tar",
    ["-xf", archivePath, "-C", targetRoot],
    { env: process.env, forward: false },
  );
  if (extracted.exitCode !== 0) {
    throw new Error("Unable to extract the pinned Python commit");
  }
  await rm(archivePath, { force: true });
}

export async function preparePythonReferenceSnapshot(paths, dependencies = {}) {
  if (paths.pythonReferenceRoot !== undefined) {
    return {
      cleanup: async () => undefined,
      root: paths.pythonReferenceRoot,
      temporaryRoot: undefined,
    };
  }
  const temporaryRoot = await (
    dependencies.mkdtemp?.() ??
      mkdtemp(join(tmpdir(), "onepix-m4-python-reference-"))
  );
  const root = join(temporaryRoot, "snapshot");
  await mkdir(root);
  try {
    await (
      dependencies.archive?.(root, temporaryRoot) ??
        archivePythonReference(paths, root, temporaryRoot)
    );
  } catch (error) {
    await rm(temporaryRoot, { force: true, recursive: true });
    throw error;
  }
  return {
    cleanup: () => rm(temporaryRoot, { force: true, recursive: true }),
    root,
    temporaryRoot,
  };
}

async function defaultPythonIdentity(paths, platform) {
  const tree = await spawnCapture(
    "git",
    [
      "-C",
      paths.pythonEnvironmentRoot,
      "ls-tree",
      "-r",
      "-z",
      PINNED_PYTHON_COMMIT,
    ],
    { env: process.env, forward: false },
  );
  if (tree.exitCode !== 0) {
    throw new Error("Pinned Python commit is unavailable");
  }
  const identity = await verifyPythonSnapshot(
    paths.pythonReferenceRoot,
    tree.output,
    { platform },
  );
  return {
    commit: PINNED_PYTHON_COMMIT,
    implementation: "python-0.3.0",
    snapshot: paths.pythonSnapshotName ??
      basename(paths.pythonReferenceRoot),
    sourceTreeSha256: hash(identity.join("\n")),
    verifiedFiles: identity.length,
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

function pathsFor(repositoryRoot) {
  return {
    pythonEnvironmentRoot:
      process.env.ONEPIX_M4_PYTHON_ENV_ROOT ?? defaultPythonEnvironmentRoot,
    pythonReferenceRoot: process.env.ONEPIX_M4_PYTHON_REFERENCE_ROOT,
    repositoryRoot,
  };
}

async function requireCandidate(git, expected) {
  const current = await git(["rev-parse", "HEAD"]);
  if (current !== expected) {
    throw new Error(`M4 candidate changed from ${expected} to ${current}`);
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
      "M4 tracked worktree became dirty while canonical gate was running",
    );
  }
}

export async function runM4Canonical(options = {}, dependencies = {}) {
  const repositoryRoot =
    dependencies.repositoryRoot ?? defaultRepositoryRoot;
  const platform = dependencies.platform ?? hostPlatform();
  const architecture = dependencies.arch ?? hostArch();
  const paths = pathsFor(repositoryRoot);
  const git = dependencies.git ??
    ((args) => defaultGit(repositoryRoot, args));
  const clock = dependencies.clock ?? { now: () => new Date() };
  const runId = options.runId ?? dependencies.runId?.() ?? randomUUID();
  if (!/^[a-zA-Z0-9._-]{8,128}$/u.test(runId)) {
    throw new TypeError("M4 canonical run ID is invalid");
  }
  const execute = dependencies.execute ??
    ((executable, args, runOptions) =>
      spawnCapture(executable, args, {
        cwd: repositoryRoot,
        env: runOptions.env,
      }));
  const candidate = await git(["rev-parse", "HEAD"]);
  if (!/^[a-f0-9]{40}$/u.test(candidate)) {
    throw new Error("M4 candidate is not a full Git commit");
  }
  const evidenceDirectory = join(
    repositoryRoot,
    "test-results",
    "m4",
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
    throw new Error("M4 canonical gate rejects a dirty tracked worktree");
  }
  const startedAt = clock.now().toISOString();
  const preparedPython = dependencies.pythonIdentity === undefined
    ? await preparePythonReferenceSnapshot(paths, dependencies.pythonSnapshot)
    : {
      cleanup: async () => undefined,
      root: paths.pythonReferenceRoot ?? defaultPythonReferenceRoot,
      temporaryRoot: undefined,
    };
  paths.pythonReferenceRoot = preparedPython.root;
  if (preparedPython.temporaryRoot !== undefined) {
    paths.pythonSnapshotName = "fresh-git-archive";
  }
  try {
  const [versions, pythonIdentity, goldenIdentity] = await Promise.all([
    dependencies.versions?.() ?? defaultVersions(platform),
    dependencies.pythonIdentity?.() ?? defaultPythonIdentity(paths, platform),
    dependencies.goldenIdentity?.() ?? defaultGoldenIdentity(repositoryRoot),
  ]);
  if (pythonIdentity.commit !== PINNED_PYTHON_COMMIT) {
    throw new Error("M4 Python identity does not match the pinned commit");
  }

  const runDirectory = join(evidenceDirectory, "runs", runId);
  await mkdir(dirname(runDirectory), { recursive: true });
  await mkdir(runDirectory);
  const commandRecords = [];
  const evidence = [];
  let status = "PASS";

  for (const [index, command] of M4_CANONICAL_COMMANDS.entries()) {
    await requireCandidate(git, candidate);
    const commandStartedAt = clock.now().toISOString();
    const args = command.args.map((value) => expand(value, paths));
    const invocation = command.executable === "pnpm"
      ? dependencies.pnpmInvocation?.(args) ??
        resolvePnpmInvocation(args, { platform })
      : { args, executable: commandExecutable(command.executable, platform) };
    const env = {
      ...process.env,
      ...(command.id.startsWith("python-")
        ? {
          PIXELLE_REFERENCE_ROOT: paths.pythonReferenceRoot,
          PYTHONPATH: paths.pythonReferenceRoot,
        }
        : {}),
      ...(command.id === "quick-create-e2e"
        ? { ONEPIX_M4_FIXTURE_CAPABILITIES: "1" }
        : {}),
    };
    let result;
    let networkAudit;
    try {
      if (command.executable === "pnpm") {
        const audited = await runWithM4NetworkAudit(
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
      } else {
        result = await execute(invocation.executable, invocation.args, { env, shell: false });
      }
    } catch (error) {
      result = {
        exitCode: 1,
        output: error instanceof Error ? `${error.message}\n` : "Command failed\n",
      };
    }
    await requireCandidate(git, candidate);
    if (options.allowDirty !== true) await requireCleanWorktree(git);
    const output = sanitizeOutput(result.output, paths);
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
    fixtureCatalogSha256: goldenIdentity.fixtureCatalogSha256,
    goldenIndexSha256: goldenIdentity.goldenIndexSha256,
    lane: "local",
    nodeVersion: versions.node,
    packaged: false,
    platform,
    pnpmVersion: versions.pnpm,
    python: pythonIdentity,
    runId,
    ...(options.repeatAttempt === undefined
      ? {}
      : { repeatAttempt: options.repeatAttempt }),
    schemaVersion: 1,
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
  } finally {
    await preparedPython.cleanup();
  }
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
        throw new TypeError("M4 repeat attempt must be between 1 and 20");
      }
      repeatAttempt = parsed;
      index += 1;
      continue;
    }
    if (value === "--run-id") {
      runId = args[index + 1];
      if (runId === undefined || !/^[a-zA-Z0-9._-]{8,128}$/u.test(runId)) {
        throw new TypeError("M4 canonical run ID is invalid");
      }
      index += 1;
      continue;
    }
    throw new TypeError(`Unknown M4 canonical argument: ${value}`);
  }
  return {
    allowDirty,
    repeatAttempt,
    ...(runId === undefined ? {} : { runId }),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await runM4Canonical(parseCanonicalArgs(process.argv.slice(2)));
    process.exitCode = result.status === "PASS" ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

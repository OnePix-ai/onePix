import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  rm,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { resolvePnpmInvocation } from "./m4-process.mjs";
import { writeJsonAtomic } from "./run-m4-canonical.mjs";

const defaultRepositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const commandIds = Object.freeze([
  "python-characterization",
  "python-ruff",
  "m4-tests",
  "m4-coverage",
  "real-media",
  "quick-create-e2e",
]);

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function spawnInherited(executable, args, cwd, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd,
      env,
      shell: false,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal !== null) {
        reject(new Error(`M4 repeat attempt terminated by ${signal}`));
        return;
      }
      resolve(code ?? 1);
    });
  });
}

function gitValue(repositoryRoot, args) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd: repositoryRoot,
      env: process.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code !== 0) {
        reject(new Error(`git ${args.join(" ")} failed`));
        return;
      }
      resolve(output.trim());
    });
  });
}

function exactKeys(value, expected, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  const actual = Object.keys(value).sort();
  if (actual.join("\0") !== [...expected].sort().join("\0")) {
    throw new Error(`${label} schema is invalid`);
  }
}

function validTimestamp(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

export async function validateM4AttemptEvidence(
  path,
  expected,
  dependencies = {},
) {
  const read = dependencies.readFile ?? readFile;
  const bytes = await read(path);
  const record = JSON.parse(bytes.toString("utf8"));
  exactKeys(record, [
    "architecture",
    "candidate",
    "commands",
    "completedAt",
    "dirtyDevelopmentOverride",
    "evidence",
    "fixtureCatalogSha256",
    "goldenIndexSha256",
    "lane",
    "nodeVersion",
    "packaged",
    "platform",
    "pnpmVersion",
    "python",
    "repeatAttempt",
    "runId",
    "schemaVersion",
    "startedAt",
    "status",
    "trusted",
  ], "M4 canonical attempt");
  if (
    record.candidate !== expected.candidate ||
    record.repeatAttempt !== expected.attempt ||
    record.runId !== expected.runId ||
    record.schemaVersion !== 1 ||
    record.status !== "PASS" ||
    record.lane !== "local" ||
    record.trusted !== false ||
    record.packaged !== false ||
    record.dirtyDevelopmentOverride !== false
  ) {
    throw new Error("M4 canonical attempt identity is invalid");
  }
  if (
    !/^[a-f0-9]{64}$/u.test(record.fixtureCatalogSha256) ||
    !/^[a-f0-9]{64}$/u.test(record.goldenIndexSha256) ||
    typeof record.architecture !== "string" ||
    typeof record.platform !== "string" ||
    typeof record.nodeVersion !== "string" ||
    typeof record.pnpmVersion !== "string"
  ) {
    throw new Error("M4 canonical attempt environment identity is invalid");
  }
  exactKeys(record.python, [
    "commit",
    "implementation",
    "snapshot",
    "sourceTreeSha256",
    "verifiedFiles",
  ], "M4 Python identity");
  if (
    record.python.commit !== "848b054e4fae40dabc62ec58e960b573e83793ac" ||
    record.python.implementation !== "python-0.3.0" ||
    typeof record.python.snapshot !== "string" ||
    !/^[a-f0-9]{64}$/u.test(record.python.sourceTreeSha256) ||
    !Number.isSafeInteger(record.python.verifiedFiles) ||
    record.python.verifiedFiles < 1
  ) {
    throw new Error("M4 Python identity is invalid");
  }
  if (
    !validTimestamp(record.startedAt) ||
    !validTimestamp(record.completedAt) ||
    Date.parse(record.startedAt) < Date.parse(expected.launchedAt) ||
    Date.parse(record.completedAt) < Date.parse(record.startedAt)
  ) {
    throw new Error("M4 canonical attempt timestamps are stale or invalid");
  }
  if (
    !Array.isArray(record.commands) ||
    !Array.isArray(record.evidence) ||
    record.commands.length !== commandIds.length ||
    record.evidence.length !== commandIds.length
  ) {
    throw new Error("M4 canonical attempt must contain six command records");
  }
  const evidenceHashes = [];
  for (const [index, id] of commandIds.entries()) {
    const command = record.commands[index];
    const nodeCommand = index >= 2;
    exactKeys(command, [
      "completedAt",
      "exitCode",
      "id",
      ...(nodeCommand
        ? ["externalIoAttempts", "networkDenialReadyProcesses"]
        : []),
      "outputSha256",
      "startedAt",
    ], `M4 canonical command ${index + 1}`);
    if (
      command.id !== id ||
      command.exitCode !== 0 ||
      !/^[a-f0-9]{64}$/u.test(command.outputSha256) ||
      !validTimestamp(command.startedAt) ||
      !validTimestamp(command.completedAt) ||
      (nodeCommand &&
        (command.externalIoAttempts !== 0 ||
          !Number.isSafeInteger(command.networkDenialReadyProcesses) ||
          command.networkDenialReadyProcesses < 1))
    ) {
      throw new Error(`M4 canonical command ${index + 1} is invalid`);
    }
    const evidence = record.evidence[index];
    exactKeys(evidence, ["path", "sha256"], `M4 evidence ${index + 1}`);
    const expectedPath = [
      "test-results",
      "m4",
      expected.candidate,
      "local",
      "runs",
      expected.runId,
      `command-${String(index + 1).padStart(2, "0")}.log`,
    ].join("/");
    if (
      evidence.path !== expectedPath ||
      evidence.sha256 !== command.outputSha256
    ) {
      throw new Error(`M4 evidence ${index + 1} identity is invalid`);
    }
    const evidenceBytes = await read(join(expected.repositoryRoot, evidence.path));
    const actualHash = sha256(evidenceBytes);
    if (actualHash !== evidence.sha256) {
      throw new Error(`M4 evidence ${index + 1} hash mismatch`);
    }
    evidenceHashes.push(actualHash);
  }
  return {
    candidate: record.candidate,
    evidenceHashes,
    evidenceSha256: sha256(bytes),
    runId: record.runId,
    status: record.status,
  };
}

async function defaultRunCanonical(attempt, context) {
  const attemptPath = join(
    context.evidenceDirectory,
    `attempt-${String(attempt).padStart(2, "0")}.json`,
  );
  await rm(attemptPath, { force: true });
  const commandArgs = [
    "test:m4:canonical",
    "--",
    "--repeat-attempt",
    String(attempt),
    "--run-id",
    context.runId,
  ];
  const invocation = context.pnpmInvocation?.(commandArgs) ??
    resolvePnpmInvocation(commandArgs, context);
  const exitCode = await (
    context.executeCanonical?.(
      invocation.executable,
      invocation.args,
      context.repositoryRoot,
      process.env,
    ) ?? spawnInherited(
      invocation.executable,
      invocation.args,
      context.repositoryRoot,
      process.env,
    )
  );
  if (exitCode !== 0) {
    throw new Error(`M4 canonical attempt ${attempt} failed with exit ${exitCode}`);
  }
  return validateM4AttemptEvidence(attemptPath, {
    attempt,
    candidate: context.candidate,
    launchedAt: context.launchedAt,
    repositoryRoot: context.repositoryRoot,
    runId: context.runId,
  });
}

async function requireCandidate(git, candidate) {
  const current = await git(["rev-parse", "HEAD"]);
  if (current !== candidate) {
    throw new Error(`M4 repeat candidate changed from ${candidate} to ${current}`);
  }
}

async function requireCleanWorktree(git) {
  const dirty = await git(["status", "--porcelain", "--untracked-files=no"]);
  if (dirty !== "") {
    throw new Error("M4 repeat gate requires a clean tracked worktree");
  }
}

export async function runM4Repeat(dependencies = {}) {
  const repositoryRoot =
    dependencies.repositoryRoot ?? defaultRepositoryRoot;
  const git = dependencies.git ??
    ((args) => gitValue(repositoryRoot, args));
  const clock = dependencies.clock ?? { now: () => new Date() };
  const createRunId = dependencies.runId ?? randomUUID;
  const candidate = await git(["rev-parse", "HEAD"]);
  if (!/^[a-f0-9]{40}$/u.test(candidate)) {
    throw new Error("M4 repeat candidate is not a full Git commit");
  }
  await requireCleanWorktree(git);
  const evidenceDirectory = join(
    repositoryRoot,
    "test-results",
    "m4",
    candidate,
    "local",
  );
  await mkdir(evidenceDirectory, { recursive: true });
  const summaryPath = join(evidenceDirectory, "repeat-summary.json");
  await rm(summaryPath, { force: true });
  const attempts = [];
  const startedAt = clock.now().toISOString();

  for (let attempt = 1; attempt <= 20; attempt += 1) {
    await requireCandidate(git, candidate);
    await requireCleanWorktree(git);
    const runId = createRunId();
    const launchedAt = clock.now().toISOString();
    const context = {
      ...dependencies,
      candidate,
      evidenceDirectory,
      launchedAt,
      repositoryRoot,
      runId,
    };
    const result = await (
      dependencies.runCanonical?.(attempt, context) ??
        defaultRunCanonical(attempt, context)
    );
    await requireCandidate(git, candidate);
    await requireCleanWorktree(git);
    if (
      result.candidate !== candidate ||
      result.status !== "PASS" ||
      result.runId !== runId
    ) {
      throw new Error(`M4 canonical attempt ${attempt} is not bound to ${candidate}`);
    }
    attempts.push({
      attempt,
      candidate,
      ...(result.evidenceHashes === undefined
        ? {}
        : { evidenceHashes: result.evidenceHashes }),
      ...(result.evidenceSha256 === undefined
        ? {}
        : { evidenceSha256: result.evidenceSha256 }),
      runId,
      status: "PASS",
    });
  }

  if (attempts.length !== 20) {
    throw new Error("M4 repeat summary requires exactly 20 PASS attempts");
  }
  const summary = {
    attempts,
    candidate,
    completedAt: clock.now().toISOString(),
    lane: "local",
    packaged: false,
    schemaVersion: 1,
    startedAt,
    status: "PASS",
    trusted: false,
  };
  await writeJsonAtomic(summaryPath, summary, {
    beforeRename: async () => {
      await requireCandidate(git, candidate);
      await requireCleanWorktree(git);
    },
  });
  return summary;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runM4Repeat();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

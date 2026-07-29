import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  assertM5AEvidenceGeneration,
  assertM5AEvidencePaths,
  readM5AEvidenceGeneration,
  safeSnapshotIdentity,
  validateM5ARunId,
  writeM5AEvidenceGeneration,
  writeJsonAtomic,
} from "./run-m5a-canonical.mjs";

const repositoryRootDefault = dirname(dirname(fileURLToPath(import.meta.url)));

export const M5A_REPEAT_ATTEMPTS = 20;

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
        reject(new Error(`M5A repeat attempt terminated by ${signal}`));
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
      stdio: ["ignore", "pipe", "inherit"],
    });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal !== null || code !== 0) {
        reject(new Error(`git ${args.join(" ")} failed`));
        return;
      }
      resolve(output.trim());
    });
  });
}

async function requireCandidate(git, candidate) {
  if (await git(["rev-parse", "HEAD"]) !== candidate) {
    throw new Error("M5A repeat candidate changed");
  }
  if (await git(["status", "--porcelain", "--untracked-files=no"]) !== "") {
    throw new Error("M5A repeat rejects a dirty tracked worktree");
  }
}

async function assertCanonicalGenerationShape(localRoot, canonicalRunId) {
  const expectedLocal = new Set(["canonical.json", "generation.json", "runs"]);
  const localEntries = await readdir(localRoot);
  if (
    localEntries.length !== expectedLocal.size ||
    localEntries.some((name) => !expectedLocal.has(name))
  ) {
    throw new Error("M5A canonical generation contains unexpected evidence");
  }
  const runsRoot = join(localRoot, "runs");
  const runEntries = await readdir(runsRoot);
  if (
    runEntries.length !== 1 ||
    runEntries[0] !== canonicalRunId
  ) {
    throw new Error("M5A canonical generation contains unexpected evidence");
  }
  const runRoot = join(runsRoot, canonicalRunId);
  const expectedLogs = new Set([
    "version.log",
    ...Array.from({ length: 7 }, (_value, index) =>
      `command-${String(index + 1).padStart(2, "0")}.log`),
  ]);
  const logEntries = await readdir(runRoot);
  if (
    logEntries.length !== expectedLogs.size ||
    logEntries.some((name) => !expectedLogs.has(name))
  ) {
    throw new Error("M5A canonical generation contains unexpected evidence");
  }
  for (const path of [
    join(localRoot, "canonical.json"),
    join(localRoot, "generation.json"),
    runRoot,
    ...logEntries.map((name) => join(runRoot, name)),
  ]) {
    const metadata = await lstat(path);
    if (
      metadata.isSymbolicLink() ||
      (path === runRoot ? !metadata.isDirectory() : !metadata.isFile())
    ) {
      throw new Error("M5A canonical generation contains unexpected evidence");
    }
  }
}

async function defaultRunCanonical(attempt, context) {
  const runId = `repeat-${String(attempt).padStart(2, "0")}-${context.nonce}`;
  const exitCode = await spawnInherited(
    process.execPath,
    [
      join(context.repositoryRoot, "scripts", "run-m5a-canonical.mjs"),
      "--expected-candidate",
      context.candidate,
      "--repeat-attempt",
      String(attempt),
      "--generation-id",
      context.generationId,
      "--run-id",
      runId,
    ],
    context.repositoryRoot,
    process.env,
  );
  if (exitCode !== 0) {
    throw new Error(`M5A canonical attempt ${attempt} failed with exit ${exitCode}`);
  }
  const path = join(
    context.localRoot,
    `attempt-${String(attempt).padStart(2, "0")}.json`,
  );
  return JSON.parse(await readFile(path, "utf8"));
}

export async function runM5ARepeat(dependencies = {}) {
  const repositoryRoot = dependencies.repositoryRoot ?? repositoryRootDefault;
  const git = dependencies.git ?? ((args) => gitValue(repositoryRoot, args));
  const candidate = await git(["rev-parse", "HEAD"]);
  if (!/^[a-f0-9]{40}$/u.test(candidate)) {
    throw new Error("M5A repeat candidate is not a full Git commit");
  }
  await requireCandidate(git, candidate);
  const snapshot = safeSnapshotIdentity(await git(["ls-files", "-s"]));
  const nonce = dependencies.nonce ?? String(Date.now());
  if (!/^[a-z0-9]{8,32}$/u.test(nonce)) {
    throw new TypeError("M5A repeat nonce is invalid");
  }
  const localRoot = join(
    dependencies.evidenceRoot ?? repositoryRoot,
    "test-results",
    "m5a",
    candidate,
    "local",
  );
  const evidenceRoot = dependencies.evidenceRoot ?? repositoryRoot;
  const validateRepeatPaths = () =>
    assertM5AEvidencePaths(evidenceRoot, localRoot);
  await validateRepeatPaths();
  const generation = assertM5AEvidenceGeneration(
    await readM5AEvidenceGeneration(localRoot),
    {
      candidate,
      nextAttempt: 0,
      safeSnapshotId: snapshot.safeSnapshotId,
      safeSnapshotSha256: snapshot.safeSnapshotSha256,
      status: "CANONICAL_PASS",
    },
  );
  await validateRepeatPaths();
  let canonical;
  try {
    canonical = JSON.parse(
      await readFile(join(localRoot, "canonical.json"), "utf8"),
    );
  } catch {
    throw new Error("M5A repeat requires matching canonical PASS evidence");
  }
  if (
    canonical.candidate !== candidate ||
    canonical.generationId !== generation.generationId ||
    canonical.safeSnapshotId !== snapshot.safeSnapshotId ||
    canonical.safeSnapshotSha256 !== snapshot.safeSnapshotSha256 ||
    canonical.status !== "PASS" ||
    canonical.repeatAttempt !== undefined
  ) {
    throw new Error("M5A repeat requires matching canonical PASS evidence");
  }
  await validateRepeatPaths();
  await assertCanonicalGenerationShape(localRoot, canonical.runId);
  const summaryPath = join(localRoot, "repeat-summary.json");
  const attempts = [];
  const startedAt = (dependencies.now?.() ?? new Date()).toISOString();
  await validateRepeatPaths();
  let activeGeneration = await writeM5AEvidenceGeneration(localRoot, {
    ...generation,
    nextAttempt: 1,
    status: "REPEAT_RUNNING",
    updatedAt: startedAt,
  });
  for (let attempt = 1; attempt <= M5A_REPEAT_ATTEMPTS; attempt += 1) {
    await requireCandidate(git, candidate);
    await validateRepeatPaths();
    const path = join(
      localRoot,
      `attempt-${String(attempt).padStart(2, "0")}.json`,
    );
    validateM5ARunId(
      `repeat-${String(attempt).padStart(2, "0")}-${nonce}`,
    );
    await (
      dependencies.runCanonical?.(attempt, {
        candidate,
        generationId: generation.generationId,
        localRoot,
        nonce,
        repositoryRoot,
      }) ??
      defaultRunCanonical(attempt, {
        candidate,
        generationId: generation.generationId,
        localRoot,
        nonce,
        repositoryRoot,
      })
    );
    await requireCandidate(git, candidate);
    await validateRepeatPaths();
    const bytes = await readFile(path);
    const record = JSON.parse(bytes.toString("utf8"));
    const result = {
      attempt,
      candidate: record.candidate,
      commandOutputHashes: record.evidence?.map(({ sha256: digest }) => digest),
      evidenceSha256: sha256(bytes),
      runId: record.runId,
      status: record.status,
    };
    if (
      result.attempt !== attempt ||
      result.candidate !== candidate ||
      result.status !== "PASS" ||
      record.generationId !== generation.generationId ||
      record.safeSnapshotId !== snapshot.safeSnapshotId ||
      record.safeSnapshotSha256 !== snapshot.safeSnapshotSha256 ||
      record.repeatAttempt !== attempt ||
      !Array.isArray(result.commandOutputHashes) ||
      result.commandOutputHashes.length !== 7 ||
      typeof result.evidenceSha256 !== "string" ||
      typeof result.runId !== "string"
    ) {
      throw new Error(`M5A canonical attempt ${attempt} is not candidate-bound PASS evidence`);
    }
    attempts.push(result);
    await validateRepeatPaths();
    activeGeneration = await writeM5AEvidenceGeneration(localRoot, {
      ...activeGeneration,
      nextAttempt: attempt + 1,
      updatedAt: (dependencies.now?.() ?? new Date()).toISOString(),
    });
  }
  if (
    attempts.length !== M5A_REPEAT_ATTEMPTS ||
    new Set(attempts.map(({ runId }) => runId)).size !== M5A_REPEAT_ATTEMPTS
  ) {
    throw new Error("M5A repeat requires exactly 20 unique PASS attempts");
  }
  const summary = {
    attemptSetSha256: sha256(JSON.stringify(attempts)),
    attempts,
    candidate,
    completedAt: (dependencies.now?.() ?? new Date()).toISOString(),
    generationId: generation.generationId,
    safeSnapshotId: snapshot.safeSnapshotId,
    safeSnapshotSha256: snapshot.safeSnapshotSha256,
    schemaVersion: 1,
    startedAt,
    status: "PASS",
  };
  await requireCandidate(git, candidate);
  await validateRepeatPaths();
  await writeJsonAtomic(summaryPath, summary);
  await validateRepeatPaths();
  await writeM5AEvidenceGeneration(localRoot, {
    ...activeGeneration,
    status: "COMPLETE",
    updatedAt: summary.completedAt,
  });
  await requireCandidate(git, candidate);
  return summary;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runM5ARepeat();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

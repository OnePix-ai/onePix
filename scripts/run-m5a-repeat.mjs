import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  resetEvidenceGeneration,
  validateM5ARunId,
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
  const bytes = await readFile(path);
  const record = JSON.parse(bytes.toString("utf8"));
  return {
    attempt,
    candidate: record.candidate,
    commandOutputHashes: record.evidence.map(({ sha256: digest }) => digest),
    evidenceSha256: sha256(bytes),
    runId: record.runId,
    status: record.status,
  };
}

export async function runM5ARepeat(dependencies = {}) {
  const repositoryRoot = dependencies.repositoryRoot ?? repositoryRootDefault;
  const git = dependencies.git ?? ((args) => gitValue(repositoryRoot, args));
  const candidate = await git(["rev-parse", "HEAD"]);
  if (!/^[a-f0-9]{40}$/u.test(candidate)) {
    throw new Error("M5A repeat candidate is not a full Git commit");
  }
  await requireCandidate(git, candidate);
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
  await resetEvidenceGeneration(
    dependencies.evidenceRoot ?? repositoryRoot,
    localRoot,
  );
  const summaryPath = join(localRoot, "repeat-summary.json");
  await rm(summaryPath, { force: true });
  const attempts = [];
  const startedAt = (dependencies.now?.() ?? new Date()).toISOString();
  for (let attempt = 1; attempt <= M5A_REPEAT_ATTEMPTS; attempt += 1) {
    await requireCandidate(git, candidate);
    const path = join(
      localRoot,
      `attempt-${String(attempt).padStart(2, "0")}.json`,
    );
    validateM5ARunId(
      `repeat-${String(attempt).padStart(2, "0")}-${nonce}`,
    );
    await rm(path, { force: true });
    const result = await (
      dependencies.runCanonical?.(attempt, {
        candidate,
        localRoot,
        nonce,
        repositoryRoot,
      }) ??
      defaultRunCanonical(attempt, {
        candidate,
        localRoot,
        nonce,
        repositoryRoot,
      })
    );
    await requireCandidate(git, candidate);
    if (
      result.attempt !== attempt ||
      result.candidate !== candidate ||
      result.status !== "PASS" ||
      !Array.isArray(result.commandOutputHashes) ||
      result.commandOutputHashes.length !== 7 ||
      typeof result.evidenceSha256 !== "string" ||
      typeof result.runId !== "string"
    ) {
      throw new Error(`M5A canonical attempt ${attempt} is not candidate-bound PASS evidence`);
    }
    attempts.push(result);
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
    schemaVersion: 1,
    startedAt,
    status: "PASS",
  };
  await requireCandidate(git, candidate);
  await writeJsonAtomic(summaryPath, summary);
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

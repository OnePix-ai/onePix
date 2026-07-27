import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  readFile,
  rm,
} from "node:fs/promises";
import { platform } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { writeJsonAtomic } from "./run-m4-canonical.mjs";

const defaultRepositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function spawnInherited(executable, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd,
      env: process.env,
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

async function defaultRunCanonical(attempt, context) {
  const executable = platform() === "win32" ? "pnpm.cmd" : "pnpm";
  const exitCode = await spawnInherited(
    executable,
    [
      "test:m4:canonical",
      "--",
      "--repeat-attempt",
      String(attempt),
    ],
    context.repositoryRoot,
  );
  if (exitCode !== 0) {
    throw new Error(`M4 canonical attempt ${attempt} failed with exit ${exitCode}`);
  }
  const path = join(
    context.evidenceDirectory,
    `attempt-${String(attempt).padStart(2, "0")}.json`,
  );
  const bytes = await readFile(path);
  const record = JSON.parse(bytes.toString("utf8"));
  return {
    candidate: record.candidate,
    evidenceSha256: createHash("sha256").update(bytes).digest("hex"),
    status: record.status,
  };
}

async function requireCandidate(git, candidate) {
  const current = await git(["rev-parse", "HEAD"]);
  if (current !== candidate) {
    throw new Error(`M4 repeat candidate changed from ${candidate} to ${current}`);
  }
}

export async function runM4Repeat(dependencies = {}) {
  const repositoryRoot =
    dependencies.repositoryRoot ?? defaultRepositoryRoot;
  const git = dependencies.git ??
    ((args) => gitValue(repositoryRoot, args));
  const candidate = await git(["rev-parse", "HEAD"]);
  if (!/^[a-f0-9]{40}$/u.test(candidate)) {
    throw new Error("M4 repeat candidate is not a full Git commit");
  }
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
  const startedAt = new Date().toISOString();

  for (let attempt = 1; attempt <= 20; attempt += 1) {
    await requireCandidate(git, candidate);
    const result = await (
      dependencies.runCanonical?.(attempt, {
        candidate,
        evidenceDirectory,
        repositoryRoot,
      }) ??
        defaultRunCanonical(attempt, {
          candidate,
          evidenceDirectory,
          repositoryRoot,
        })
    );
    await requireCandidate(git, candidate);
    if (result.candidate !== candidate || result.status !== "PASS") {
      throw new Error(`M4 canonical attempt ${attempt} is not bound to ${candidate}`);
    }
    attempts.push({
      attempt,
      candidate,
      ...(result.evidenceSha256 === undefined
        ? {}
        : { evidenceSha256: result.evidenceSha256 }),
      status: "PASS",
    });
  }

  if (attempts.length !== 20) {
    throw new Error("M4 repeat summary requires exactly 20 PASS attempts");
  }
  const summary = {
    attempts,
    candidate,
    completedAt: new Date().toISOString(),
    lane: "local",
    packaged: false,
    schemaVersion: 1,
    startedAt,
    status: "PASS",
    trusted: false,
  };
  await writeJsonAtomic(summaryPath, summary);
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

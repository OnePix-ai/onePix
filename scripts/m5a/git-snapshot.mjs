import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

const candidatePattern = /^[a-f0-9]{40}$/u;

function exactCandidate(bytes) {
  const candidate = Buffer.from(bytes).toString("utf8").trim();
  if (!candidatePattern.test(candidate)) {
    throw new TypeError("M5A candidate is not a full Git commit");
  }
  return candidate;
}

function safeSnapshotIdentity(indexBytes) {
  const safeSnapshotSha256 = createHash("sha256")
    .update(indexBytes)
    .digest("hex");
  return {
    safeSnapshotId: `m5a_safe_snapshot_${safeSnapshotSha256}`,
    safeSnapshotSha256,
  };
}

function runGitBytes({ args, env, executable }) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) {
        resolve(Buffer.concat(stdout));
        return;
      }
      reject(new Error(`M5A Git command failed: ${Buffer.concat(stderr).toString("utf8").trim()}`));
    });
  });
}

export async function captureM5AGitSnapshot(context, dependencies = {}) {
  const runGit = dependencies.runGit ?? runGitBytes;
  const untrackedFiles = dependencies.untrackedFiles ?? "all";
  if (!["all", "no"].includes(untrackedFiles)) {
    throw new TypeError("M5A Git snapshot untracked policy is invalid");
  }
  const invoke = (args) => runGit({
    args: ["-C", context.repositoryRoot, ...args],
    env: context.gitEnvironment,
    executable: context.gitExecutable,
  });
  const candidate = exactCandidate(await invoke(["rev-parse", "HEAD"]));
  const status = await invoke([
    "status",
    "--porcelain=v1",
    "-z",
    `--untracked-files=${untrackedFiles}`,
  ]);
  const indexBytes = Buffer.from(await invoke(["ls-files", "-s", "-z"]));
  const completedCandidate = exactCandidate(await invoke(["rev-parse", "HEAD"]));
  if (completedCandidate !== candidate) {
    throw new Error("M5A candidate changed during guarded execution");
  }
  return Object.freeze({
    candidate,
    dirty: status.length !== 0,
    indexBytes,
    ...safeSnapshotIdentity(indexBytes),
  });
}

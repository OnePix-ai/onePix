import { createHash } from "node:crypto";

import { runPROVIDER_COREBoundedProcess } from "./bounded-process.mjs";

const candidatePattern = /^[a-f0-9]{40}$/u;

function exactCandidate(bytes) {
  const candidate = Buffer.from(bytes).toString("utf8").trim();
  if (!candidatePattern.test(candidate)) {
    throw new TypeError("PROVIDER_CORE candidate is not a full Git commit");
  }
  return candidate;
}

function safeSnapshotIdentity(indexBytes) {
  const safeSnapshotSha256 = createHash("sha256")
    .update(indexBytes)
    .digest("hex");
  return {
    safeSnapshotId: `provider-core_safe_snapshot_${safeSnapshotSha256}`,
    safeSnapshotSha256,
  };
}

export async function runPROVIDER_COREGitCommand(
  { args, cwd, env, executable },
  dependencies = {},
) {
  const result = await runPROVIDER_COREBoundedProcess(executable, args, {
    cwd,
    env,
    maxStderrBytes: 64 * 1024,
    maxStdoutBytes: 16 * 1024 * 1024,
    maxTotalBytes: 16 * 1024 * 1024 + 64 * 1024,
    spawnProcess: dependencies.spawnProcess,
  });
  if (result.code !== 0 || result.signal !== null) {
    throw new Error(
      `PROVIDER_CORE Git command failed: ${result.stderr.toString("utf8").trim()}`,
    );
  }
  return result.stdout;
}

export async function capturePROVIDER_COREGitSnapshot(context, dependencies = {}) {
  const runGit = dependencies.runGit ??
    ((call) => runPROVIDER_COREGitCommand(call, dependencies));
  const untrackedFiles = dependencies.untrackedFiles ?? "all";
  if (!["all", "no"].includes(untrackedFiles)) {
    throw new TypeError("PROVIDER_CORE Git snapshot untracked policy is invalid");
  }
  const invoke = (args) => runGit({
    args: ["-C", context.repositoryRoot, ...args],
    cwd: context.repositoryRoot,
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
    throw new Error("PROVIDER_CORE candidate changed during guarded execution");
  }
  return Object.freeze({
    candidate,
    dirty: status.length !== 0,
    indexBytes,
    ...safeSnapshotIdentity(indexBytes),
  });
}

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  resolveNodeCliInvocation,
  runWithM5ANetworkAudit,
} from "../m5a-network-guard.mjs";
import { runM5ABoundedProcess } from "../m5a/bounded-process.mjs";
import {
  captureM5ABootstrapSnapshot,
  createM5AExecutionContext,
} from "../m5a/execution-context.mjs";
import { captureM5AGitSnapshot } from "../m5a/git-snapshot.mjs";

export const M5B_REPOSITORY_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const defaultPhaseDeadlineMs = 300_000;

export async function createM5BRunnerContext(dependencies = {}) {
  return dependencies.executionContext ?? createM5AExecutionContext({
    repositoryRoot: resolve(dependencies.repositoryRoot ?? M5B_REPOSITORY_ROOT),
    snapshot: captureM5ABootstrapSnapshot(dependencies.runtime ?? process),
  }, dependencies);
}

export async function captureM5BRunnerSnapshot(context, dependencies = {}) {
  return dependencies.snapshot?.(context) ?? captureM5AGitSnapshot(context, {
    untrackedFiles: "all",
  });
}

export function requireCleanM5BSnapshot(snapshot, expected) {
  if (snapshot.dirty) throw new Error("M5B gate rejects a dirty tracked worktree");
  if (!/^[a-f0-9]{40}$/u.test(snapshot.candidate)) {
    throw new Error("M5B candidate is not a full Git commit");
  }
  if (
    expected !== undefined &&
    (
      snapshot.candidate !== expected.candidate ||
      snapshot.safeSnapshotId !== expected.safeSnapshotId ||
      snapshot.safeSnapshotSha256 !== expected.safeSnapshotSha256
    )
  ) throw new Error("M5B candidate or snapshot changed during guarded execution");
  return snapshot;
}

function resolveM5BNodeCli(context, packageName, binName, args, options) {
  return options.nodeCliInvocation?.(packageName, binName, args, context) ??
    resolveNodeCliInvocation(packageName, binName, args, {
      ...options,
      execPath: context.nodeExecutable,
      repositoryRoot: context.repositoryRoot,
    });
}

function boundedM5BOptions(context, options, environment) {
  return {
    cwd: options.cwd ?? context.repositoryRoot,
    env: environment,
    maxStderrBytes: 32 * 1024 * 1024,
    maxStdoutBytes: 64 * 1024 * 1024,
    maxTotalBytes: 64 * 1024 * 1024,
    timeoutMs: options.timeoutMs ?? defaultPhaseDeadlineMs,
    onChunk(kind, chunk) {
      (kind === "stderr" ? process.stderr : process.stdout).write(chunk);
    },
  };
}

export async function runM5BBoundedNodeCli(
  context,
  packageName,
  binName,
  args,
  options = {},
) {
  const invocation = resolveM5BNodeCli(context, packageName, binName, args, options);
  const result = await (options.runBoundedProcess ?? runM5ABoundedProcess)(
    invocation.executable,
    invocation.args,
    boundedM5BOptions(context, options, context.environment),
  );
  if (result.code !== 0 || result.signal !== null) {
    throw new Error(`M5B ${options.phase ?? "child"} failed with exit ${result.code ?? result.signal}`);
  }
  return Object.freeze({ networkEvidence: "NOT_MEASURED", result });
}

export async function runM5BNodeCli(context, packageName, binName, args, options = {}) {
  const invocation = resolveM5BNodeCli(context, packageName, binName, args, options);
  const { audit, value: result } = await (
    options.runWithNetworkAudit ?? runWithM5ANetworkAudit
  )(
    (environment) => (options.runBoundedProcess ?? runM5ABoundedProcess)(
      invocation.executable,
      invocation.args,
      boundedM5BOptions(context, options, environment),
    ),
    {
      allowedNodeEntrypoints: [invocation.args[0]],
      env: context.environment,
      executionContext: context,
      mediaRuntimeExecutables: options.mediaRuntimeExecutables,
      packageSmokeExecutable: options.packageSmokeExecutable,
      phase: options.phase,
    },
  );
  if (result.code !== 0 || result.signal !== null) {
    throw new Error(`M5B ${options.phase ?? "child"} failed with exit ${result.code ?? result.signal}`);
  }
  return Object.freeze({ ...audit, result });
}

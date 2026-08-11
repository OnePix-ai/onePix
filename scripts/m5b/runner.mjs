import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  resolveNodeCliInvocation,
  runWithPROVIDER_CORENetworkAudit,
} from "../quality/provider-core/network-guard.mjs";
import { runPROVIDER_COREBoundedProcess } from "../quality/provider-core/bounded-process.mjs";
import {
  capturePROVIDER_COREBootstrapSnapshot,
  createPROVIDER_COREExecutionContext,
} from "../quality/provider-core/execution-context.mjs";
import { capturePROVIDER_COREGitSnapshot } from "../quality/provider-core/git-snapshot.mjs";

export const M5B_REPOSITORY_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const defaultPhaseDeadlineMs = 300_000;

export async function createM5BRunnerContext(dependencies = {}) {
  return dependencies.executionContext ?? createPROVIDER_COREExecutionContext({
    repositoryRoot: resolve(dependencies.repositoryRoot ?? M5B_REPOSITORY_ROOT),
    snapshot: capturePROVIDER_COREBootstrapSnapshot(dependencies.runtime ?? process),
  }, dependencies);
}

export async function captureM5BRunnerSnapshot(context, dependencies = {}) {
  return dependencies.snapshot?.(context) ?? capturePROVIDER_COREGitSnapshot(context, {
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
  const result = await (options.runBoundedProcess ?? runPROVIDER_COREBoundedProcess)(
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
    options.runWithNetworkAudit ?? runWithPROVIDER_CORENetworkAudit
  )(
    (environment) => (options.runBoundedProcess ?? runPROVIDER_COREBoundedProcess)(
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

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  resolveNodeCliInvocation,
  runWithProviderCoreNetworkAudit,
} from "../provider-core/network-guard.mjs";
import { runProviderCoreBoundedProcess } from "../provider-core/bounded-process.mjs";
import {
  captureProviderCoreBootstrapSnapshot,
  createProviderCoreExecutionContext,
} from "../provider-core/execution-context.mjs";
import { captureProviderCoreGitSnapshot } from "../provider-core/git-snapshot.mjs";

export const WORKFLOW_PROVIDERS_REPOSITORY_ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const defaultPhaseDeadlineMs = 300_000;

export async function createWorkflowProvidersRunnerContext(dependencies = {}) {
  return dependencies.executionContext ?? createProviderCoreExecutionContext({
    repositoryRoot: resolve(dependencies.repositoryRoot ?? WORKFLOW_PROVIDERS_REPOSITORY_ROOT),
    snapshot: captureProviderCoreBootstrapSnapshot(dependencies.runtime ?? process),
  }, dependencies);
}

export async function captureWorkflowProvidersRunnerSnapshot(context, dependencies = {}) {
  return dependencies.snapshot?.(context) ?? captureProviderCoreGitSnapshot(context, {
    untrackedFiles: "all",
  });
}

export function requireCleanWorkflowProvidersSnapshot(snapshot, expected) {
  if (snapshot.dirty) throw new Error("Workflow providers gate rejects a dirty tracked worktree");
  if (!/^[a-f0-9]{40}$/u.test(snapshot.candidate)) {
    throw new Error("Workflow providers candidate is not a full Git commit");
  }
  if (
    expected !== undefined &&
    (
      snapshot.candidate !== expected.candidate ||
      snapshot.safeSnapshotId !== expected.safeSnapshotId ||
      snapshot.safeSnapshotSha256 !== expected.safeSnapshotSha256
    )
  ) throw new Error("Workflow providers candidate or snapshot changed during guarded execution");
  return snapshot;
}

function resolveWorkflowProvidersNodeCli(context, packageName, binName, args, options) {
  return options.nodeCliInvocation?.(packageName, binName, args, context) ??
    resolveNodeCliInvocation(packageName, binName, args, {
      ...options,
      execPath: context.nodeExecutable,
      repositoryRoot: context.repositoryRoot,
    });
}

function boundedWorkflowProvidersOptions(context, options, environment) {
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

export async function runWorkflowProvidersBoundedNodeCli(
  context,
  packageName,
  binName,
  args,
  options = {},
) {
  const invocation = resolveWorkflowProvidersNodeCli(context, packageName, binName, args, options);
  const result = await (options.runBoundedProcess ?? runProviderCoreBoundedProcess)(
    invocation.executable,
    invocation.args,
    boundedWorkflowProvidersOptions(context, options, context.environment),
  );
  if (result.code !== 0 || result.signal !== null) {
    throw new Error(`Workflow providers ${options.phase ?? "child"} failed with exit ${result.code ?? result.signal}`);
  }
  return Object.freeze({ networkEvidence: "NOT_MEASURED", result });
}

export async function runWorkflowProvidersNodeCli(context, packageName, binName, args, options = {}) {
  const invocation = resolveWorkflowProvidersNodeCli(context, packageName, binName, args, options);
  const { audit, value: result } = await (
    options.runWithNetworkAudit ?? runWithProviderCoreNetworkAudit
  )(
    (environment) => (options.runBoundedProcess ?? runProviderCoreBoundedProcess)(
      invocation.executable,
      invocation.args,
      boundedWorkflowProvidersOptions(context, options, environment),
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
    throw new Error(`Workflow providers ${options.phase ?? "child"} failed with exit ${result.code ?? result.signal}`);
  }
  return Object.freeze({ ...audit, result });
}

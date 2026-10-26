import { createHash } from "node:crypto";
import type { TaskStore } from "@onepix/application";
import type { ProviderConfigSnapshot, ProviderInvocationScope, ProviderRegistryLease } from "@onepix/model-ports";
import { canonicalProviderJson } from "@onepix/provider-adapters";
import type { DesktopPipelineRunCompositionPortOptions } from "./full-pipeline-port.js";

export function createRetainedImageConfigurationReader(options: {
  readonly snapshots: { loadForTask(taskId: string): Promise<ProviderConfigSnapshot | undefined> };
  readonly tasks: Pick<TaskStore, "loadRun">;
  readonly providers: { restore(snapshot: ProviderConfigSnapshot, taskId: string, scope: ProviderInvocationScope): Promise<Pick<ProviderRegistryLease, "imageConfiguration" | "release">> };
}): NonNullable<DesktopPipelineRunCompositionPortOptions["retainedImageConfiguration"]> {
  return async (taskId, selection, expected, signal) => {
    signal.throwIfAborted();
    const [snapshot, run] = await Promise.all([options.snapshots.loadForTask(taskId), options.tasks.loadRun(taskId)]);
    if (!snapshot || !run || snapshot.snapshot_id !== expected.id || createHash("sha256").update(canonicalProviderJson(snapshot)).digest("hex") !== expected.digest) throw Error("final_timing_image_snapshot_changed");
    const lease = await options.providers.restore(snapshot, taskId, run.provider_invocation_scope);
    try {
      signal.throwIfAborted();
      if (!lease.imageConfiguration) throw Error("final_timing_image_configuration_missing");
      return lease.imageConfiguration(selection);
    } finally { lease.release(); }
  };
}

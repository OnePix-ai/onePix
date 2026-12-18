import { createHash } from "node:crypto";
import { cloudDownloadRequestSchema } from "@onepix/contracts";
import type { TaskEventRecordV1, TaskRunV1 } from "@onepix/domain";
import type { ProviderConfigSnapshot } from "@onepix/model-ports";
import {
  canonicalProviderJson, directMediaModelBindingMatchesModel, verifyProviderConfigSnapshot,
  type DefaultDirectMediaTaskBindingStore, type DirectMediaTaskOutputOwner, type DirectMediaTaskRecovery,
} from "@onepix/provider-adapters";
import { hasTerminalDownloadFailure } from "../history/project-history.js";
import { bindingsFor } from "./direct-media-composition.js";
import { readDirectMediaSafeFailure } from "./direct-media-observations.js";

interface LegacyCloudDownload {
  readonly bindings: DefaultDirectMediaTaskBindingStore;
  readonly run: TaskRunV1;
  readonly events: readonly TaskEventRecordV1[];
  readonly snapshot: ProviderConfigSnapshot;
  readonly owners: readonly DirectMediaTaskOutputOwner[];
  readonly cloud_task_id: string;
}

export async function restoreCloudBinding(
  input: LegacyCloudDownload,
  signal: AbortSignal,
): Promise<DirectMediaTaskRecovery> {
  signal.throwIfAborted();
  const { run, events, cloud_task_id, bindings } = input;
  const { task_id } = run;
  if (!hasTerminalDownloadFailure(run, events) ||
      !cloudDownloadRequestSchema.safeParse({ task_id, cloud_task_id }).success) throw unavailable();

  // Only the unique failure of the final produce_assets attempt is evidence.
  const terminal = events.findLast(row => row.task_id === task_id && row.kind === "pipeline");
  const trace = terminal && events.findLast(row => row.task_id === task_id &&
    row.journal_sequence < terminal.journal_sequence && row.kind === "trace" && row.event.name === "direct-media.safe-failure");
  const failure = trace && readDirectMediaSafeFailure(trace, task_id);
  if (!failure || failure.code !== "DOWNLOAD_FAILED" || failure.phase !== "download" || failure.retryable) throw unavailable();

  const snapshot = verifyProviderConfigSnapshot(input.snapshot);
  const snapshotDigest = createHash("sha256").update(canonicalProviderJson(snapshot)).digest("hex");
  const owners = input.owners.filter(owner => owner.task_id === task_id && owner.provider_snapshot_digest === snapshotDigest);
  let commit: ((signal: AbortSignal) => Promise<DirectMediaTaskRecovery>) | undefined;
  for (const profile of snapshot.profiles) {
    if (!profile.enabled || !profile.credential_ref || profile.provider_id !== failure.provider_id ||
        profile.adapter.id !== failure.adapter_id || profile.adapter.version !== failure.adapter_version) continue;
    for (const binding of bindingsFor(profile)) {
      const { protocol } = binding;
      if (protocol.capability !== "video" || protocol.model_id !== failure.model_id || protocol.submission !== "async-task") continue;
      const model = profile.models.find(item => item.verified && item.model_id === failure.model_id &&
        directMediaModelBindingMatchesModel(binding, profile.profile_id, item));
      if (!model) continue;
      for (const owner of owners) {
        signal.throwIfAborted();
        const candidate = await bindings.prepareDownloadRestore({
          task_id, snapshot, profile, model, protocol, credential_ref: profile.credential_ref,
          request_digest: owner.request_digest, external_task_ref: cloud_task_id,
        }, owner, failure.binding_digest);
        if (!candidate) continue;
        if (commit) throw unavailable();
        commit = candidate;
      }
    }
  }
  if (!commit) throw unavailable();
  return commit(signal);
}

function unavailable() { return new Error("cloud_download_unavailable"); }

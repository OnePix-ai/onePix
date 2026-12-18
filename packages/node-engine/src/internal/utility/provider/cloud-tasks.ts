import { createHash } from "node:crypto";
import { creationAdmissionIdentity } from "@onepix/agent-contracts";
import { canonicalCreationValue } from "@onepix/application";
import {
  cloudDownloadRequestSchema, cloudDownloadResultSchema, cloudTaskSummarySchema,
  type CloudDownloadRequestV1, type CloudDownloadResultV1, type CloudTaskSummaryV1,
} from "@onepix/contracts";
import { taskIdSchema, type TaskId, type TaskRunV1 } from "@onepix/domain";
import type { ProviderConfigSnapshot } from "@onepix/model-ports";
import {
  verifyDirectMediaTaskRecovery, verifyProviderConfigSnapshot,
  type DefaultDirectMediaTaskBindingStore, type DirectMediaTaskOutputOwner, type DirectMediaTaskRecovery,
} from "@onepix/provider-adapters";
import type { NativeExecutionOwnership } from "../../../execution-ownership.js";
import { assertCreationAdmissionNotCancelled } from "../task-session/creation-cancellation.js";
import type { DesktopCreationEntry } from "../task-session/creation-entry.js";
import type { NativeSeriesChildAuthority } from "../task-session/creation-series-proof.js";
import { cloudTaskKey, type UtilityDirectMediaTerminalObservationService } from "./direct-media-observations.js";
import type { UtilityProviderHost } from "./host.js";
import { restoreCloudBinding } from "./legacy-cloud-download.js";

interface Dependencies {
  entry: DesktopCreationEntry;
  providers: Pick<UtilityProviderHost, "downloadAcceptedMedia">;
  ownership: Pick<NativeExecutionOwnership, "withSession" | "withTask" | "verifyTask">;
  bindings: DefaultDirectMediaTaskBindingStore;
  observations: Pick<UtilityDirectMediaTerminalObservationService, "recordCloudTask" | "listCloudTasks" | "isDurable">;
  series?: Pick<NativeSeriesChildAuthority, "resolve">;
}

interface Authority {
  snapshot: ProviderConfigSnapshot;
  owners?: Array<DirectMediaTaskOutputOwner & { capability: "video" | "image" }>;
}

function unavailable(): never { throw Error("cloud_download_unavailable"); }
function digest(value: unknown) {
  return createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
}

async function authorityFor(deps: Dependencies, run: TaskRunV1, signal: AbortSignal): Promise<Authority> {
  signal.throwIfAborted();
  const {entry} = deps;
  if (run.status !== "failed" && run.status !== "interrupted") return unavailable();
  const snapshot = verifyProviderConfigSnapshot(await entry.dependencies.savedSnapshots?.loadForTask(run.task_id));
  if (run.origin?.kind === "standalone") return {snapshot};
  const admission = await entry.originalAdmission(run.task_id);
  const snapshotDigest = digest(snapshot);
  if (!admission || run.origin?.kind !== "creation" || run.task_id !== admission.task_id ||
      run.origin.operation_id !== admission.operation_id || run.origin.task_session_id !== admission.task_session_id ||
      admission.identity_digest !== digest(creationAdmissionIdentity(admission)) || admission.input_digest !== digest(admission.request) ||
      admission.provider_snapshot?.id !== snapshot.snapshot_id || admission.provider_snapshot.digest !== snapshotDigest) return unavailable();
  const parent = admission.series_parent ? await deps.series?.resolve(admission, signal) : undefined;
  if (admission.series_parent && !parent) return unavailable();
  const owner = parent ?? admission;
  await assertCreationAdmissionNotCancelled(admission, entry.journal);
  if (parent) await assertCreationAdmissionNotCancelled(parent, entry.journal);
  const state = await entry.sessions.get(owner.task_session_id);
  const operation = state?.operations.find(op => op.id === owner.operation_id);
  if (!state || state.session.task_session_id !== owner.task_session_id ||
      state.session.scope !== owner.scope || state.session.project_id !== owner.project_id ||
      !operation?.dispatched_at || operation.cancel_requested_at || operation.status === "cancelled" ||
      operation.provider_id !== "desktop_pipeline" || operation.input_digest !== owner.input_digest) return unavailable();
  // Each shot has a different provider call. Do not infer the last call from the
  // session cursor, which may already point to another revision of the work.
  const owners: NonNullable<Authority["owners"]> = [];
  for (const call of operation.provider_calls ?? []) {
    if (call.provider_task_id === run.task_id && call.status === "unknown" &&
        call.request_digest && call.provider_snapshot_digest === snapshotDigest &&
        (call.capability === "video" || call.capability === "image")) {
      owners.push({task_id:run.task_id, call_id:call.id, provider_snapshot_digest:snapshotDigest,
        request_digest:call.request_digest, capability:call.capability});
    }
  }
  return {snapshot, owners};
}

function eligible(row: DirectMediaTaskRecovery, authority: Authority): boolean {
  if (!row.download_failed || row.state !== "polling" || !row.request_digest ||
      row.identity.snapshot_id !== authority.snapshot.snapshot_id || row.protocol.submission !== "async-task") return false;
  const owner = row.output_owner;
  if (!authority.owners) return !owner;
  return !!owner && authority.owners.filter(call =>
    call.capability === row.protocol.capability && call.task_id === owner.task_id &&
    call.call_id === owner.call_id && call.request_digest === owner.request_digest &&
    call.provider_snapshot_digest === owner.provider_snapshot_digest).length === 1;
}

export function createCloudTaskService(deps: Dependencies) {
  const {bindings, entry, ownership, observations, providers} = deps;
  const tasks = entry.dependencies.tasks;

  async function list(taskId: TaskId, signal: AbortSignal): Promise<CloudTaskSummaryV1[]> {
    const id = taskIdSchema.parse(taskId);
    signal.throwIfAborted();
    const [history, active, run] = await Promise.all([
      observations.listCloudTasks(id, signal).catch(() => []),
      bindings.listForTask(id).catch(() => []),
      tasks.loadRun(id),
    ]);
    if (!run || run.task_id !== id) return [];
    const rows = new Map(history.map(row => [row.cloud_task_key, row]));
    const authority = active.some(row => row.download_failed)
      ? await authorityFor(deps, run, signal).catch(() => undefined) : undefined;
    for (const item of active) {
      const row = verifyDirectMediaTaskRecovery(item);
      if (row.identity.task_id !== id) continue;
      const key = cloudTaskKey(row);
      const prior = rows.get(key);
      if (prior?.artifact) continue;
      const summary = cloudTaskSummarySchema.safeParse({
        cloud_task_key:key, cloud_task_id:row.identity.external_task_ref, provider_id:row.identity.provider_id,
        model_id:row.identity.model_id, capability:row.protocol.capability,
        status:row.state === "completed" ? "downloaded" : row.state === "detached" ? "detached"
          : row.download_failed ? "download_failed" : "accepted",
        can_recover: !!authority && eligible(row, authority),
      });
      if (summary.success) rows.set(key, summary.data);
    }
    signal.throwIfAborted();
    return [...rows.values()];
  }

  async function recover(value: CloudDownloadRequestV1, signal: AbortSignal): Promise<CloudDownloadResultV1> {
    const input = cloudDownloadRequestSchema.parse(value);
    const id = input.task_id;
    signal.throwIfAborted();
    const initial = await tasks.loadRun(id);
    if (!initial || initial.task_id !== id || !initial.origin) return unavailable();
    const locked = (active: AbortSignal) => ownership.withTask(id, active, async owned => {
      await ownership.verifyTask(id);
      const run = await tasks.loadRun(id);
      if (!run || digest(run) !== digest(initial)) return unavailable();
      const authority = await authorityFor(deps, run, owned);
      const history = await observations.listCloudTasks(id, owned);
      const live = await bindings.listForTask(id);
      let item: DirectMediaTaskRecovery;
      if ("cloud_task_id" in input && live.length === 0) {
        // The historical hash must match before persisting a number or making a GET.
        if (history.length || !authority.owners || !entry.dependencies.events) return unavailable();
        const owners = authority.owners.filter(row => row.capability === "video").map(({capability:_, ...owner}) => owner);
        item = await restoreCloudBinding({
          bindings, run, events:await entry.dependencies.events.read(id), owners,
          snapshot:authority.snapshot, cloud_task_id:input.cloud_task_id,
        }, owned);
      } else {
        // A prior manual lookup may have persisted the verified number before
        // the connection failed. Reuse that same receipt on the next attempt.
        const matches = live.filter(row => "cloud_task_key" in input
          ? cloudTaskKey(row) === input.cloud_task_key
          : row.identity.external_task_ref === input.cloud_task_id);
        if (matches.length !== 1) return unavailable();
        item = verifyDirectMediaTaskRecovery(matches[0]);
        const key = cloudTaskKey(item);
        if (history.some(row => row.cloud_task_key === key && row.artifact)) return unavailable();
      }
      if (item.identity.task_id !== id || !eligible(item, authority)) return unavailable();
      const output = await providers.downloadAcceptedMedia(authority.snapshot, item, owned);
      owned.throwIfAborted();
      const observation = {kind:"output" as const, artifact:output.artifact};
      if (output.task_id !== id || output.artifact.task_id !== id || output.kind !== item.protocol.capability ||
          output.artifact.kind !== output.kind || !await observations.isDurable(observation)) return unavailable();
      await ownership.verifyTask(id);
      owned.throwIfAborted();
      // Preserve the normal accounting handoff. No pipeline, new generation,
      // session advancement, or edit to the failed run is performed here.
      await observations.recordCloudTask(item, "downloaded", output.artifact);
      await bindings.complete({identity:item.identity, expected_state:"polling", observation, output});
      return cloudDownloadResultSchema.parse({task_id:id, cloud_task_key:cloudTaskKey(item), artifact:output.artifact});
    });
    return initial.origin.kind === "creation"
      ? ownership.withSession(initial.origin.task_session_id, signal, locked) : locked(signal);
  }

  return {list, recover};
}

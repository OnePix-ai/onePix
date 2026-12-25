import type { TaskResourceStore } from "@onepix/persistence";
import type { CreationAdmissionV2 } from "@onepix/agent-contracts";
import { reconcileCloudStage } from "./cloud-reconciliation.js";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { creationAdmissionIdentity } from "@onepix/agent-contracts";
import { canonicalCreationValue } from "@onepix/application";
import {
  cloudDownloadRequestSchema, cloudDownloadResultSchema, cloudTaskSummarySchema,
  type CloudDownloadRequestV1, type CloudDownloadResultV1, type CloudTaskSummaryV1,
} from "@onepix/contracts";
import { taskIdSchema, type TaskId, type TaskRunV1 } from "@onepix/domain";
import { ProviderOperationError, type ProviderConfigSnapshot } from "@onepix/model-ports";
import {
  AcceptedTaskNotReadyError, verifyDirectMediaTaskRecovery, verifyProviderConfigSnapshot,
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
  pause?(delay:number,signal:AbortSignal):Promise<void>;
  resources: Pick<TaskResourceStore,"putJson">;
  entry: DesktopCreationEntry;
  providers: Pick<UtilityProviderHost, "downloadAcceptedMedia" | "inspectAcceptedMedia">;
  ownership: Pick<NativeExecutionOwnership, "withSession" | "withTask" | "verifyTask">;
  bindings: DefaultDirectMediaTaskBindingStore;
  observations: Pick<UtilityDirectMediaTerminalObservationService, "recordCloudTask" | "listCloudTasks" | "isDurable">;
  series?: Pick<NativeSeriesChildAuthority, "resolve">;
}

interface Authority {
  admission?: CreationAdmissionV2;
  pendingStage?: boolean;
  settled?: Set<string>;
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
  const running = run.status === "running" && run.origin?.kind === "creation" && run.pipeline_id === "image-to-video";
  if (run.status !== "failed" && run.status !== "interrupted" && !running) return unavailable();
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
  const stage = !parent && !admission.batch_parent && admission.source.kind === "stage" ? admission : undefined;
  if (stage && (operation.admission_digest!==stage.identity_digest || operation.provider_receipt!==run.task_id)) return unavailable();
  if (running && (!stage || operation.capability!=="image-to-video" || !("pipeline_id" in stage.request) ||
      stage.request.pipeline_id!=="image-to-video" || !entry.dependencies.kernel?.interruptAbandoned)) return unavailable();
  const settled=new Set<string>();
  const cursor=stage ? (await entry.journal.readHead(owner.task_session_id))?.continuation : undefined;
  // A settled shot does not need another recovery while its siblings are still pending.
  const pendingStage=!!stage && !operation.provider_calls?.some(call=>call.status==="unknown" || call.status==="dispatched") &&
    (["unknown","running","dispatched"].includes(operation.status) ||
    stage.source.kind==="stage" && cursor?.status==="active" && cursor.continuation_id===stage.source.continuation_id);
  for (const call of operation.provider_calls ?? []) {
    if (call.provider_task_id === run.task_id && (call.status === "unknown" || !!stage) &&
        call.request_digest && call.provider_snapshot_digest === snapshotDigest &&
        (call.capability === "video" || call.capability === "image")) {
      if (call.status==="succeeded" || call.status==="failed") settled.add(call.id);
      owners.push({task_id:run.task_id, call_id:call.id, provider_snapshot_digest:snapshotDigest,
        request_digest:call.request_digest, capability:call.capability});
    }
  }
  return {snapshot, owners, settled, pendingStage, ...(stage && {admission:stage})};
}

function eligible(row: DirectMediaTaskRecovery, authority: Authority, terminal = false): boolean {
  if (!(row.state === "polling" || row.state === "completed" && row.output) || !row.request_digest ||
      row.identity.snapshot_id !== authority.snapshot.snapshot_id || row.protocol.submission !== "async-task") return false;
  const owner = row.output_owner;
  if (!authority.owners) return !owner;
  if (owner && authority.settled?.has(owner.call_id) && !row.output && !terminal) return false;
  return !!owner && authority.owners.filter(call =>
    call.capability === row.protocol.capability && call.task_id === owner.task_id &&
    call.call_id === owner.call_id && call.request_digest === owner.request_digest &&
    call.provider_snapshot_digest === owner.provider_snapshot_digest).length === 1;
}

export function createCloudTaskService(deps: Dependencies) {
  const {bindings, entry, ownership, observations, providers} = deps;
  const tasks = entry.dependencies.tasks;
  const now = () => entry.dependencies.clock.now();
  const inflight = new Map<string, Promise<CloudDownloadResultV1>>();

  function project(row: DirectMediaTaskRecovery, prior: CloudTaskSummaryV1 | undefined, authority?: Authority): CloudTaskSummaryV1 {
    const remote = prior?.remote_status;
    const terminal = remote === "failed" || remote === "cancelled";
    const checked = prior?.checked_at;
    const elapsed = checked ? now().getTime() - Date.parse(checked) : Infinity;
    const wait = (remote === "queued" || remote === "running" || prior?.issue === "check_unavailable") &&
      elapsed >= 0 && elapsed < 5000;
    const allowed = !!authority && eligible(row,authority,terminal);
    const reconcile = allowed && !!authority?.admission && (authority.pendingStage ||
      row.output_owner && !authority.settled?.has(row.output_owner.call_id));
    const status = terminal ? "failed" : row.state === "completed" || prior?.artifact ? "downloaded" : row.state === "detached" ? "detached"
      : row.download_failed ? "download_failed" : "accepted";
    const can_recover = allowed && !terminal && status !== "downloaded";
    return cloudTaskSummarySchema.parse({
      cloud_task_key:cloudTaskKey(row), cloud_task_id:row.identity.external_task_ref, provider_id:row.identity.provider_id,
      model_id:row.identity.model_id, capability:row.protocol.capability, status, can_recover,
      ...(prior?.artifact && status==="downloaded" && {artifact:prior.artifact}),
      ...(checked && {checked_at:checked}), ...(remote && {remote_status:remote}),
      ...(prior?.issue && status!=="downloaded" && {issue:prior.issue}),
      retry_generation:false,
      next_action:status === "downloaded" ? reconcile || (allowed && row.output && !prior?.artifact) ? "reconcile" : "inspect"
        : terminal ? reconcile ? "reconcile" : "report" : !allowed ? "inspect" : wait ? "wait"
        : remote === "succeeded" || row.download_failed ? "recover-download" : "refresh_cloud_status",
      ...(wait && can_recover && {retry_after_ms:5000-elapsed}),
    });
  }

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
    const authority = active.length
      ? await authorityFor(deps, run, signal).catch(() => undefined) : undefined;
    // Probe the cross-process lease. Only an explicit refresh under both
    // locks may interrupt an abandoned run. Listing never changes the run.
    let busy = false;
    if (authority && run.status === "running") {
      busy = await ownership.withTask(id,signal,async()=>false).catch(()=>true);
    }
    for (const item of active) {
      const row = verifyDirectMediaTaskRecovery(item);
      if (row.identity.task_id !== id) continue;
      const key = cloudTaskKey(row);
      const prior = rows.get(key);
      const summary = project(row,prior,authority);
      if (run.status==="running" && summary.can_recover) {
        summary.can_recover=false;
        summary.next_action=busy ? "wait" : "refresh_cloud_status";
        if (busy) {
          summary.issue="execution_busy";
          summary.retry_after_ms=5000;
        }
      }
      rows.set(key, summary);
    }
    signal.throwIfAborted();
    return [...rows.values()];
  }

  async function recover(value: CloudDownloadRequestV1, signal: AbortSignal): Promise<CloudDownloadResultV1> {
    signal.throwIfAborted();
    const input = cloudDownloadRequestSchema.parse(value);
    const key = digest(input);
    const pending = inflight.get(key);
    if (pending) {
      const result = await pending;
      signal.throwIfAborted();
      return result;
    }
    const work = "follow_until_ready" in input ? followAccepted(input, signal) : recoverOwned(input, signal);
    inflight.set(key,work);
    try { return await work; } finally { inflight.delete(key); }
  }

  // A follow has no submission route. Each probe takes the ordinary receipt
  // and session leases afresh, so sleep never holds a task or session lock.
  async function followAccepted(
    {task_id,cloud_task_key}: Extract<CloudDownloadRequestV1,{follow_until_ready:true}>,
    signal: AbortSignal,
  ): Promise<CloudDownloadResultV1> {
    const bound = {task_id,cloud_task_key};
    const deadline = now().getTime() + 300_000;
    const pause = deps.pause ?? ((ms:number,active:AbortSignal) => sleep(ms,undefined,{signal:active}));
    for (let attempt = 0; ; attempt++) {
      const checked = await recover({...bound,refresh_only:true},signal);
      signal.throwIfAborted();
      const row = checked.cloud_task;
      if (!row || row.issue || !row.can_recover || row.retry_generation !== false) return checked;
      if (row.remote_status === "succeeded" && row.next_action === "recover-download") {
        return recover(bound,signal);
      }
      if (row.next_action !== "wait" || !row.retry_after_ms ||
          (row.remote_status !== "running" && row.remote_status !== "queued")) return checked;
      const remaining = deadline - now().getTime();
      if (remaining <= 0) return checked;
      await pause(Math.min(remaining,row.retry_after_ms),signal);
      signal.throwIfAborted();
      if (attempt >= 59 || now().getTime() >= deadline) return checked;
    }
  }

  async function recoverOwned(value: CloudDownloadRequestV1, signal: AbortSignal): Promise<CloudDownloadResultV1> {
    const input = cloudDownloadRequestSchema.parse(value);
    const id = input.task_id;
    signal.throwIfAborted();
    const initial = await tasks.loadRun(id);
    if (!initial || initial.task_id !== id || !initial.origin) return unavailable();
    const locked = async (active: AbortSignal) => {
      if (initial.status !== "running") return transfer(active,initial);
      if (!("refresh_only" in input && input.refresh_only) || initial.origin?.kind !== "creation" ||
          initial.pipeline_id!=="image-to-video") return unavailable();
      const stopped=await entry.dependencies.kernel.interruptAbandoned?.(id, async (observed,signal)=>{
        if (digest(observed)!==digest(initial)) return false;
        const authority=await authorityFor(deps,observed,signal);
        const rows=await bindings.listForTask(id);
        const matches=rows.filter(row=>cloudTaskKey(row)===input.cloud_task_key);
        return matches.length===1 && matches[0]!.identity.task_id===id &&
          matches[0]!.state==="polling" && eligible(verifyDirectMediaTaskRecovery(matches[0]),authority);
      },active);
      const interrupted=stopped && await tasks.loadRun(id);
      if (!interrupted || interrupted.status!=="interrupted" || digest(interrupted.origin)!==digest(initial.origin)) return unavailable();
      return transfer(active,interrupted);
    };
    const transfer = (active: AbortSignal, expected: TaskRunV1) => ownership.withTask(id, active, async owned => {
      await ownership.verifyTask(id);
      const run = await tasks.loadRun(id);
      if (!run || digest(run) !== digest(expected)) return unavailable();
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

      }
      if (item.identity.task_id !== id) return unavailable();
      const key = cloudTaskKey(item);
      const prior = history.findLast(row => row.cloud_task_key === key);
      const terminal=prior?.remote_status==="failed" || prior?.remote_status==="cancelled";
      if (!eligible(item,authority,terminal)) return unavailable();
      const reconcile = async (output?: DirectMediaTaskRecovery["output"]) => {
        if (authority.admission) await reconcileCloudStage(entry,deps.resources,authority.admission,run,item,output,owned,
          () => ownership.verifyTask(id));
      };
      const current = project(item,prior,authority);
      const checked = (cloud_task: CloudTaskSummaryV1) => cloudDownloadResultSchema.parse({
        task_id:id, cloud_task_key:key, cloud_task,
      });
      const finishFailure = async (summary: CloudTaskSummaryV1) => {
        await reconcile();
        return checked({...summary,next_action:"report"});
      };
      const remoteResult = async (remote_status: NonNullable<CloudTaskSummaryV1["remote_status"]>) => {
        owned.throwIfAborted();
        await ownership.verifyTask(id);
        const details = {remote_status,checked_at:now().toISOString()};
        const next = project(item,{...current,issue:undefined,...details},authority);
        await observations.recordCloudTask(item,next.status,undefined,details);
        return remote_status==="failed" || remote_status==="cancelled" ? finishFailure(next) : checked(next);
      };
      const unavailableResult = async (error:unknown, download=false) => {
        owned.throwIfAborted();
        await ownership.verifyTask(id);
        const issue = error && typeof error === "object" && "code" in error && error.code === "CONFIG_INVALID"
          ? "configuration_unavailable" as const : download ? "download_unavailable" as const : "check_unavailable" as const;
        const details = {issue,checked_at:now().toISOString(),...(prior?.remote_status && {remote_status:prior.remote_status})};
        await observations.recordCloudTask(item,current.status,undefined,details);
        return checked(project(item,{...current,...details},authority));
      };
      if (terminal) return finishFailure(current);
      if (current.next_action === "wait") return checked(current);
      if ("refresh_only" in input && input.refresh_only) {
        if (item.state === "completed") return checked(current);
        let status: NonNullable<CloudTaskSummaryV1["remote_status"]>;
        try {
          status = await providers.inspectAcceptedMedia(authority.snapshot,item,owned);
        } catch (error) {
          return unavailableResult(error);
        }
        return remoteResult(status);
      }
      let output = item.output;
      if (!output) {
        try {
          output = await providers.downloadAcceptedMedia(authority.snapshot, item, owned);
        } catch (error) {
          if (error instanceof AcceptedTaskNotReadyError) return remoteResult(error.remote_status);
          if (error instanceof ProviderOperationError) return unavailableResult(error,error.failure.phase==="download");
          if (error instanceof Error && "code" in error && error.code==="CONFIG_INVALID") return unavailableResult(error);
          throw error;
        }
      }
      owned.throwIfAborted();
      const observation = {kind:"output" as const, artifact:output.artifact};
      if (output.task_id !== id || output.artifact.task_id !== id || output.kind !== item.protocol.capability ||
          output.artifact.kind !== output.kind || !await observations.isDurable(observation)) return unavailable();
      await ownership.verifyTask(id);
      owned.throwIfAborted();
      // Ownerless standalone jobs retire their binding on completion, so
      // preserve the receipt first. Agent jobs retain the materialized result
      // and can repair a lost history write without a second download.
      const record = () => observations.recordCloudTask(item, "downloaded", output.artifact, {
        checked_at:now().toISOString(),remote_status:"succeeded",
      });
      if (!item.output_owner && !prior?.artifact) await record();
      if (!item.output) await bindings.complete({identity:item.identity, expected_state:"polling", observation, output});
      if (item.output_owner && !prior?.artifact) await record();
      await reconcile(output);
      return cloudDownloadResultSchema.parse({task_id:id, cloud_task_key:key, artifact:output.artifact});
    });
    return initial.origin.kind === "creation"
      ? ownership.withSession(initial.origin.task_session_id, signal, locked) : locked(signal);
  }

  return {list, recover};
}

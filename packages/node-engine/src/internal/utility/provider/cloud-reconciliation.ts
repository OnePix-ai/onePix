import { createHash } from "node:crypto";
import { creationAdmissionIdentity, creationJournalEventSchema, type CreationAdmissionV2, type CreationJournalEventV2 } from "@onepix/agent-contracts";
import { resolveCreationFileContexts } from "../task-session/creation-file-references.js";
import type { TaskSessionCreationNewIntentRequestV1 } from "@onepix/contracts";
import { CreationOperationService, canonicalCreationValue, type CreationStateV2 } from "@onepix/application";
import type { ArtifactRef, TaskRunV1 } from "@onepix/domain";
import { imageGenerationResultSchema, videoGenerationResultSchema } from "@onepix/model-ports";
import type { TaskResourceStore } from "@onepix/persistence";
import type { DirectMediaTaskRecovery, DirectMediaMaterializedResult } from "@onepix/provider-adapters";
import { assertCreationAdmissionNotCancelled } from "../task-session/creation-cancellation.js";
import type { DesktopCreationEntry } from "../task-session/creation-entry.js";
import { resultSchema } from "./cloud-source.js";

type StageAdmission = CreationAdmissionV2 & {source: Extract<CreationAdmissionV2["source"], {kind:"stage"}>};
const deny = (): never => {throw Error("cloud_result_owner_changed");};

// Complete only this stage's original cursor. A later intent, conversation or
// edit owns its own cursor. Each append can be resumed after a process exit.
async function closeStage(entry: DesktopCreationEntry, admission: StageAdmission, artifact: ArtifactRef | undefined,
  stage: CreationJournalEventV2["stage"], verify: () => Promise<void>, isolated = false) {
  const {source, task_session_id, operation_id, task_id} = admission;
  let head = await entry.journal.readHead(task_session_id);
  const lane = head?.continuation;
  if (!head || !lane || lane.status !== "active" || lane.continuation_id !== source.continuation_id ||
      lane.conversation || lane.phase_feedback) return;
  const {continuation_id, action_event_id, decision_event_id} = source;
  const prefix = "cloud_" + createHash("sha256").update(admission.identity_digest).digest("hex").slice(0,40);
  const committed = new Set<string>();
  await entry.journal.visit(task_session_id, event => {
    if (event.event_id.startsWith(prefix)) committed.add(event.event_id);
  });
  const append = async (step: string, payload: CreationJournalEventV2["payload"]) => {
    await verify();
    const event = creationJournalEventSchema.parse({
      schema_version:2, task_session_id, event_id:prefix+step, sequence:head!.event_count,
      timestamp:entry.dependencies.clock.now().toISOString(), document_revision:admission.document.revision,
      stage, payload,
    });
    head = (await entry.journal.append(event,head!.revision)).head;
  };
  if (!committed.has(prefix+"_result")) {
    if (lane.active_action?.operation_id !== operation_id || lane.active_action.event_id !== action_event_id ||
        lane.active_action.decision_event_id !== decision_event_id || lane.active_decision?.event_id !== decision_event_id) return;
    await append("_result",{type:"action.observation",continuation_id,operation_id,action_event_id,status:"failed",
      output:{task_id,reason:isolated ? "cloud_result_deferred" : artifact ? "cloud_media_recovered" : "cloud_generation_failed",
        ...(artifact && {artifact}),retry_generation:false}});
  }
  if (!committed.has(prefix+"_reply")) {
    if (head.continuation?.active_decision?.event_id !== decision_event_id) return;
    await append("_reply",{type:"assistant.response",continuation_id,decision_event_id,
      text:isolated ? "已保留原云端任务待核对，接下来仅使用选中的本地素材剪辑。" : artifact ? "已找回原云端任务的素材。原时间线未改动，可以继续剪辑。" : "云端任务已失败或取消，已保留现有素材。可以继续编辑。",
      verified_previews:artifact ? [artifact] : []});
  }
  if (!head.continuation?.active_decision && !head.continuation?.active_request && !head.continuation?.active_compaction &&
      !committed.has(prefix+"_pause")) {
    await append("_pause",{type:"continuation.yield",continuation_id,reason:"cloud_result_checked"});
  }
}

function receiptLedger(entry: DesktopCreationEntry,signal:AbortSignal,verify:()=>Promise<void>) {
  return new CreationOperationService({
    store:entry.sessions.store,clock:entry.dependencies.clock,admission:{signal,verify},
    authorization:{resolve:async()=>deny()},
    port:{id:"desktop_pipeline",supports_idempotency_lookup:false,submit:async()=>deny(),lookup:async()=>deny()},
  });
}

/** A hint for the composer. Admission and source checks still run under the leases. */
export function localEditCandidate(state:CreationStateV2) {
  if (state.document.work_kind!=="video" || state.session.pending_review || state.production_phase || state.pipeline_stage_review) return;
  const blocked=state.operations.filter(op=>["unknown","prepared","running","dispatched"].includes(op.status) ||
    op.provider_calls?.some(call=>call.status==="unknown" || call.status==="dispatched"));
  const op=blocked[0];
  const calls=op?.provider_calls?.filter(call=>call.status==="unknown" || call.status==="dispatched");
  const call=calls?.[0];
  if (!op || blocked.length!==1 || !op.dispatched_at || op.cancel_requested_at || op.late_outcome ||
      op.provider_id!=="desktop_pipeline" || op.capability!=="image-to-video" || !["unknown","failed"].includes(op.status) ||
      !call || calls?.length!==1 || call.status!=="unknown" || call.capability!=="video" ||
      call.result_ref || op.provider_receipt!==call.provider_task_id || op.outcome?.provider_receipt!==call.provider_task_id) return;
  return {op,call};
}

/** A compose-only grant can leave a stopped job in its own ledger. Never infer
 * success from a file, nor give a later generation grant this exception. */
export async function isolateCloudEdit(entry:DesktopCreationEntry, state:CreationStateV2,
  request:TaskSessionCreationNewIntentRequestV1, signal:AbortSignal) {
  const caps=request.creation_authorization.capabilities;
  const refs=request.agent_composition.file_references ?? [];
  if (caps.length!==1 || caps[0]!=="creation.compose" || !refs.some(ref=>ref.kind==="video") ||
      request.research_authorization || state.revision!==request.expected_revision ||
      state.document.revision!==request.document_revision || state.session.task_session_id!==request.task_session_id) return;
  const candidate=localEditCandidate(state);
  if (!candidate) return;
  const {op,call}=candidate;
  const {task_session_id}=request, task_id=call.provider_task_id;
  const admission=await entry.originalAdmission(task_id);
  const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
  if (!admission || admission.source.kind!=="stage" || !("pipeline_id" in admission.request) ||
      admission.request.pipeline_id!=="image-to-video" || admission.batch_parent || admission.series_parent ||
      admission.task_id!==task_id || admission.task_session_id!==task_session_id || admission.operation_id!==op.id ||
      admission.scope!==state.session.scope || admission.project_id!==state.session.project_id ||
      admission.identity_digest!==op.admission_digest || admission.identity_digest!==hash(creationAdmissionIdentity(admission)) ||
      admission.input_digest!==op.input_digest || admission.input_digest!==hash(admission.request) ||
      admission.provider_snapshot?.digest!==call.provider_snapshot_digest) return;
  const owner=entry.dependencies.ownership;
  const isolate=async(active:AbortSignal)=>{
    const verify=async()=>{
      active.throwIfAborted();
      await owner?.admission().verify();
      await assertCreationAdmissionNotCancelled(admission,entry.journal);
      const run=await entry.dependencies.tasks.loadRun(task_id);
      if (!run || run.task_id!==task_id || run.pipeline_id!=="image-to-video" ||
          (run.status!=="failed" && run.status!=="interrupted") || run.origin?.kind!=="creation" ||
          run.origin.operation_id!==op.id || run.origin.task_session_id!==task_session_id) deny();
    };
    await verify();
    const cursor=(await entry.journal.readHead(task_session_id))?.continuation;
    if (cursor?.active_action && cursor.active_action.operation_id!==op.id || cursor?.conversation || cursor?.phase_feedback) return;
    try {
      const files=await resolveCreationFileContexts(entry,task_session_id,refs,active);
      if (!files.some(file=>file.media?.artifact.kind==="video") ||
          files.some(file=>!file.media || file.resource.task_id===task_id || !file.byte_count)) throw Error();
    } catch {
      active.throwIfAborted();
      throw Object.assign(Error("composition_source_unavailable"),{code:"COMPOSITION_SOURCE_UNAVAILABLE"});
    }
    if (op.status==="unknown") await receiptLedger(entry,active,verify).recordOutcome({
      task_session_id,operation_id:op.id,expected_revision:state.revision,
      outcome:{status:"failed",provider_receipt:task_id,error:{code:"WORKFLOW_FAILED",retryable:false}},
    });
    await closeStage(entry,admission as StageAdmission,undefined,op.stage,verify,true);
    return op.id;
  };
  return owner ? owner.withTask(task_id,signal,isolate) : isolate(signal);
}

/** Settle the provider receipt independently of the local pipeline failure.
 * The clip is available as a source, never silently adopted as the final film. */
export async function reconcileCloudStage(entry: DesktopCreationEntry, resources: Pick<TaskResourceStore,"putJson">,
  admission: CreationAdmissionV2, run: TaskRunV1, item: DirectMediaTaskRecovery, output: DirectMediaMaterializedResult | undefined,
  signal: AbortSignal, verifyLease: () => Promise<void>) {
  if (admission.source.kind !== "stage" || admission.series_parent || admission.batch_parent) return;
  const owner=item.output_owner;
  if (!owner || !item.request_digest || owner.request_digest !== item.request_digest) return deny();
  const {task_session_id,operation_id,task_id}=admission;
  const verify = async () => {
    signal.throwIfAborted();
    await verifyLease();
    await assertCreationAdmissionNotCancelled(admission,entry.journal);
    const current = await entry.dependencies.tasks.loadRun(task_id);
    if (!current || current.status !== run.status || current.origin?.kind !== "creation" ||
        current.origin.operation_id !== operation_id || current.origin.task_session_id !== task_session_id) return deny();
    signal.throwIfAborted();
  };
  await verify();
  const operations = receiptLedger(entry,signal,verify);
  const state=await entry.sessions.get(task_session_id);
  const op=state?.operations.find(o=>o.id===operation_id);
  const call=op?.provider_calls?.find(c=>c.id===owner.call_id);
  if (!op || op.admission_digest!==admission.identity_digest || op.provider_receipt!==task_id ||
      op.cancel_requested_at || !call || call.request_digest!==owner.request_digest) return deny();
  if (call.status==="unknown" || call.status==="dispatched") {
    const settlement={task_session_id,operation_id,call_id:call.id,request_digest:call.request_digest};
    if (output) {
      const {kind,...materialized}=output;
      const parsed=(kind==="video"?videoGenerationResultSchema:imageGenerationResultSchema).parse({
        ...materialized,adapter:item.profile.value.adapter,diagnostics:[],
      });
      const proof=resultSchema.parse({schema_version:1,kind:"creation-provider-result",provider_task_id:task_id,
        provider_snapshot_digest:owner.provider_snapshot_digest,call_id:call.id,request_digest:call.request_digest,
        recovery_admission_digest:admission.identity_digest,output:parsed});
      const result_ref=await resources.putJson(task_id,proof);
      await operations.settleProviderCall({...settlement,status:"succeeded",result_ref});
    } else await operations.settleProviderCall({...settlement,status:"failed"});
  } else if (call.status !== (output ? "succeeded" : "failed")) return deny();

  const updated=await entry.sessions.get(task_session_id);
  const current=updated?.operations.find(o=>o.id===operation_id);
  if (!updated || !current || current.cancel_requested_at) return deny();
  if (current.provider_calls?.some(c=>c.status==="unknown" || c.status==="dispatched")) return;
  if (["unknown","running","dispatched"].includes(current.status)) {
    await operations.recordOutcome({task_session_id,operation_id,expected_revision:updated.revision,
      outcome:{status:"failed",provider_receipt:task_id,
        error:{code:output ? run.error?.code ?? "WORKFLOW_FAILED" : "PROVIDER_REJECTED",retryable:false}}});
  }
  await closeStage(entry,admission as StageAdmission,output?.artifact,op.stage,verify);
}

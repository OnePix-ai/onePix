import { canonicalCreationValue, frameCutInputSchema } from "@onepix/application";
import { taskSessionCreationContinueRequestSchema, cloudTaskSummarySchema, type TaskSessionDetailViewV1 } from "@onepix/contracts";
import type { PipelineRequestV1, TaskId } from "@onepix/domain";
import type { createNodeCreationHost } from "./host.js";
import { directRecovery } from "./cli-status.js";
import { directVideoOutput } from "./internal/utility/task-session/direct-video-output.js";

type Host = Pick<Awaited<ReturnType<typeof createNodeCreationHost>>, "creationEntry" | "taskStore">;
type Admission = NonNullable<Awaited<ReturnType<Host["creationEntry"]["originalAdmission"]>>>;

const cloudTasksSchema = cloudTaskSummarySchema.array();
export async function readCliCloudTasks(
  host: Pick<Awaited<ReturnType<typeof createNodeCreationHost>>, "cloudTasks">,
  taskId: TaskId,
  signal: AbortSignal,
) {
  const rows = cloudTasksSchema.parse(await host.cloudTasks.list(taskId, signal));
  if (rows.some(row => row.artifact && row.artifact.task_id !== taskId)) throw Error("cloud_task_mismatch");
  return rows;
}

export function checkDirectReplay(admission:Admission, request:PipelineRequestV1, session:string|undefined,
  workspace:Pick<TaskSessionDetailViewV1,"project_id"|"output_policy">) {
  if (admission.source.kind!=="direct" || (session && admission.task_session_id!==session)
    || admission.scope!==workspace.output_policy || admission.project_id!==workspace.project_id
    || canonicalCreationValue(admission.request)!==canonicalCreationValue(request)) {
    throw Object.assign(Error("admission_identity_conflict"),{code:"IDENTITY_CONFLICT"});
  }
}

// A local process cannot infer another process's ownership from its in-memory map.
// Probe the same nonblocking task lease. Resume always reacquires and checks the original admission.
async function ownerState(host:Host, task:TaskId,signal:AbortSignal) {
  const owner=host.creationEntry.dependencies.ownership;
  if (!owner) return "unknown";
  try {
    return await owner.withTask(task,signal,async()=>"free" as const);
  } catch (error) {
    signal.throwIfAborted();
    return error && typeof error==="object" && "code" in error && error.code==="EXECUTION_BUSY" ? "busy" : "unknown";
  }
}

export async function directVideoObservation(host:Host,detail:TaskSessionDetailViewV1,signal:AbortSignal,target?:TaskId) {
  const selected = target ? detail.runs.find(run=>run.task_id===target)
    : detail.runs.find(run=>run.selected) ?? detail.runs.at(-1);
  if(!selected) return;
  const task=selected.task_id;
  const run=await host.taskStore.loadRun(task);
  if (!run || run.pipeline_id!=="image-to-video" || run.origin?.kind!=="creation" || run.origin.task_session_id!==detail.task_session_id) return;
  const entry=host.creationEntry;
  const admission=await entry.originalAdmission(task);
  if (!admission || admission.source.kind!=="direct" || admission.batch_parent || admission.series_parent ||
    admission.task_session_id!==detail.task_session_id || admission.operation_id!==run.origin.operation_id || "kind" in admission.request) return;
  const active=run.status==="running" || run.status==="pending" || run.status==="interrupted";
  const owner=active ? await ownerState(host,task,signal) : "unknown";
  const state=await entry.sessions.get(admission.task_session_id);
  const operation=state?.operations.find(row=>row.id===admission.operation_id);
  const calls=operation?.provider_calls?.filter(call=>call.provider_task_id===task && call.capability==="video") ?? [];
  const provider=calls.find(call=>call.status==="dispatched" || call.status==="unknown") ?? calls.at(-1);
  const checkpoint=run.status==="completed" ? undefined : await entry.dependencies.checkpoints?.load(task);
  const output=directVideoOutput(admission.request.pipeline_id,admission.request.input);
  const recovery=directRecovery({
    status:run.status, owner, available:selected.artifact_available && selected.selected,
    provider:provider?.status??"not_recorded",
    ...(checkpoint?.task_id===task && checkpoint.next_stage ? {checkpoint:checkpoint.next_stage} : {}),
  });
  const resumable=operation?.dispatched_at && !operation.cancel_requested_at &&
    (operation.status==="running" || operation.status==="dispatched") &&
    (!provider || provider.status==="succeeded" && provider.result_ref);
  return {
    task_id:task,task_session_id:admission.task_session_id,admission:"accepted",
    last_progress_at:run.updated_at, ...recovery,
    ...(recovery.next_action==="resume" && !resumable ? {next_action:"inspect"} : {}),
    ...(provider ? {provider_call_id:provider.id} : {}),
    ...(run.error ? {failure_code:run.error.code,retryable:run.error.retryable} : {}),
    requested_output:output ? {width:output.width,height:output.height,duration_seconds:output.duration_seconds??null} : null,
  };
}

/** These hints confer no authority. The original task/session fences and
 * admission are always rechecked by DesktopCreationEntry.resume. */
export function localRunProgress(pipeline:string,status:string,
  checkpoint:{completed_stage:string|null;next_stage:string|null}|undefined,owner:"busy"|"free"|"unknown") {
  if (!checkpoint) return;
  const publication=pipeline==="image-to-video" && status==="failed" &&
    checkpoint.completed_stage==="finalize" && checkpoint.next_stage===null;
  const composition=pipeline==="creation.compose" && ["running","interrupted","pending","failed"].includes(status);
  if (!publication && !composition) return;
  return {
    execution_owner:owner, retry_generation:false, automatic_retry:false,
    checkpoint_stage:checkpoint.next_stage??checkpoint.completed_stage,
    recovery_scope:publication?"publication_only":"local_composition",
    ...(publication && {publication_status:"pending_verification"}),
    next_action:owner==="free"?"resume":owner==="busy"?"wait":"inspect",
    ...(owner==="busy" && {retry_after_ms:5000}),
  };
}

export async function localRunObservation(host:Host,task:TaskId,session:string,signal:AbortSignal) {
  const entry=host.creationEntry;
  const run=await host.taskStore.loadRun(task);
  if (run?.origin?.kind!=="creation" || run.origin.task_session_id!==session ||
      run.pipeline_id!=="creation.compose" && run.pipeline_id!=="image-to-video") return;
  if (run.status==="completed") return {publication_status:"completed",retry_generation:false};
  if (run.pipeline_id==="image-to-video" && run.error?.code!=="WORKFLOW_FAILED") return;
  const checkpoint=await entry.dependencies.checkpoints?.load(task);
  if (!checkpoint || checkpoint.task_id!==task || checkpoint.pipeline_id!==run.pipeline_id ||
      !localRunProgress(run.pipeline_id,run.status,checkpoint,"unknown")) return;
  const admission=await entry.originalAdmission(task);
  if (!admission || admission.operation_id!==run.origin.operation_id || admission.task_session_id!==session ||
      admission.series_parent || admission.batch_parent || admission.batch_budget_owner ||
      "kind" in admission.request || admission.request.pipeline_id!==run.pipeline_id) return;
  if (run.pipeline_id==="creation.compose" && run.status==="failed") {
    if (run.error?.code!=="WORKFLOW_FAILED" || admission.source.kind!=="direct" ||
      !frameCutInputSchema.safeParse(admission.request.input).success || !checkpoint.original_request ||
      canonicalCreationValue(checkpoint.original_request)!==canonicalCreationValue(admission.request) ||
      canonicalCreationValue(checkpoint.context.input)!==canonicalCreationValue(admission.request.input)) return;
  }
  if (run.pipeline_id==="image-to-video" &&
      (!checkpoint.original_request || canonicalCreationValue(checkpoint.original_request)!==canonicalCreationValue(admission.request) ||
       canonicalCreationValue(checkpoint.context.input)===canonicalCreationValue(admission.request.input))) return;
  const facts=localRunProgress(run.pipeline_id,run.status,checkpoint,await ownerState(host,task,signal))!;
  return {...facts,last_progress_at:run.updated_at,local_status:run.status,
    ...(facts.next_action==="resume" && {lookup:{schema_version:1,task_id:task,task_session_id:session}})};
}

/** Only an action in this turn can make the preceding shot current again. */
export async function journalProgress(journal:Pick<import("@onepix/agent-contracts").CreationJournalStore,"visit">,session:string,requested?:string) {
  let operation_id:string|undefined,action:string|undefined,blocked:string|undefined,summary:{compaction_error:string;provider_code?:string;provider_phase?:string}|undefined;
  let revision:number|undefined,finished=false;
  await journal.visit?.(session,event=>{
    if(finished)return;
    const p=event.payload;
    let turn:string|undefined;
    if(p.type==="control.notice"){
      turn=/^Creation intent grant: (task_session_operation_[a-z0-9]{26}) [a-f0-9]{64}$/.exec(p.text)?.[1];
      const prefix="Continue creation: ";
      if(p.text.startsWith(prefix) && p.text.length<=2048){
        try {
          const parsed=taskSessionCreationContinueRequestSchema.safeParse(JSON.parse(p.text.slice(prefix.length)));
          if(parsed.success && parsed.data.task_session_id===session)turn=parsed.data.operation_id;
        } catch { /* Unstructured notices never identify an operation. */ }
      }
    }
    if(p.type==="user.message"||turn){
      if(requested && operation_id===requested){finished=true;return;}
      operation_id=turn; action=undefined; blocked=undefined; summary=undefined;
    }
    revision=event.document_revision;
    if(p.type==="action.intent") action=p.operation_id;
    else if(p.type==="continuation.start"||p.type==="continuation.resume"||p.type==="model.request"){
      blocked=undefined;summary=undefined;
    } else if(p.type==="context.compaction.failure")summary={compaction_error:p.reason,...(p.provider_code && {provider_code:p.provider_code}),...(p.provider_phase && {provider_phase:p.provider_phase})};
    else if(p.type==="context.compaction.completed")summary=undefined;
    else if(p.type==="continuation.yield" && ["context_compaction_failed","context_compaction_unknown","model_not_dispatched","provider_context_limit","context_limit"].includes(p.reason))blocked=p.reason;
  });
  return {
    ...(operation_id && {operation_id}),...(revision!==undefined && {document_revision:revision}),
    ...(action && {action_operation_id:action}),
    ...(blocked && {blocked_reason:blocked,reason:blocked,automatic_retry:false,retry_generation:false,
      dispatch_state:blocked==="context_compaction_unknown"?"unknown":"not_dispatched",
      next_action:blocked==="context_compaction_unknown"?"inspect":"continue",
      ...summary}),
  };
}

export async function agentReceipt(host:Host,session:string,operation?:string) {
  const progress=await journalProgress(host.creationEntry.journal,session,operation);
  if (operation && progress.operation_id!==operation) return;
  const action=progress.action_operation_id;
  if(!action || progress.blocked_reason) return progress;
  const admission=await host.creationEntry.admissions.get(action);
  if(!admission || admission.task_session_id!==session) return progress;
  const run=await host.taskStore.loadRun(admission.task_id);
  if(run?.origin?.kind!=="creation" || run.origin.operation_id!==action || run.origin.task_session_id!==session)return progress;
  return {...progress,task_id:run.task_id,run_id:run.task_id,dispatch_state:"accepted",local_status:run.status,
    lookup:{schema_version:1,task_id:run.task_id}};
}

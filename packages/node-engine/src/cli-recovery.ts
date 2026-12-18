import { canonicalCreationValue } from "@onepix/application";
import { cloudTaskSummarySchema, type TaskSessionDetailViewV1 } from "@onepix/contracts";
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

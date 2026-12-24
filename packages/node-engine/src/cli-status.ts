import type {TaskSessionDetailViewV1} from "@onepix/contracts";
import type {CreationCliStatus} from "@onepix/agent-execution";
import type { OnePixErrorRecord } from "@onepix/domain";
function stoppedComposition(detail:TaskSessionDetailViewV1) {
 if (!detail.creation_composition_resume_available || detail.creation_history ||
     detail.runs.some(run=>run.status==="running" || run.status==="queued")) return;
 return detail.runs.find(run=>run.selected && run.status==="failed");
}
/** Projection of actual selected work and its retained planning outcome; no new authority. */
export function creationCliStatus(detail:TaskSessionDetailViewV1,planning?:{status:string}):CreationCliStatus{
 const code=detail.creation?.recoverable_status.code;
 if(stoppedComposition(detail))return "ready";
 if(code==="execution_result_unknown"||code==="model_result_unknown")return "unknown";
 if(code==="awaiting_stage_review")return "awaiting_review";
 if(code==="completed")return "completed";
 if(detail.plan&&(detail.phase==="awaiting_approval"||code==="awaiting_plan_approval"))return "awaiting_plan_approval";
 if(code==="working"||detail.phase==="running"||detail.phase==="planning")return "pending";
 if(detail.creation_planning_ready)return "ready";
 if(planning?.status==="failed"||detail.last_outcome==="failed"||detail.last_outcome==="cancelled")return "failed";
 return "ready";
}

const nextAction = {
  ready: "inspect",
  completed: "export",
  awaiting_plan_approval: "approve",
  awaiting_review: "confirm-review",
  pending: "wait",
  unknown: "inspect",
  failed: "inspect",
} as const satisfies Record<CreationCliStatus, string>;

/** A bounded checkpoint for polling; task details and authorized retries are separate commands. */
export function creationCliProgress(
  detail: TaskSessionDetailViewV1,
  state: CreationCliStatus,
  runFailure?: OnePixErrorRecord["code"],
) {
  const work = detail.creation;
  const stopped = state === "ready" ? stoppedComposition(detail) : undefined;
  const canContinue = detail.creation_resume_available || detail.creation_model_retry_available;
  const planReady = state === "ready" && Boolean(detail.creation_planning_ready);
  const action = state === "unknown" ? (canContinue ? "continue" : "inspect")
    : planReady || detail.planning_status === "recovery_required" ? "generate"
    : canContinue && (state === "failed" || state === "ready") ? "continue"
    : nextAction[state];
  const failureCode = detail.planning_failure?.error.code ?? runFailure;
  return {
    schema_version: 1,
    task_session_id: detail.task_session_id,
    phase: detail.phase,
    state,
    reason: (planReady ? "planning_ready" : undefined) ??
      work?.recoverable_status.code ?? detail.planning_status ?? failureCode ?? detail.phase,
    next_action: action,
    ...(stopped && {
      reason: "local_composition_stopped", next_action: "resume", task_id: stopped.task_id,
      recovery_scope: "local_composition", retry_generation: false, automatic_retry: false,
    }),
    ...(detail.creation_local_edit_available && {creation_local_edit_available:true,retry_generation:false}),
    revision: detail.revision,
    updated_at: detail.updated_at,
    ...(detail.project_id === undefined ? {} : { project_id: detail.project_id }),
    ...(failureCode === undefined ? {} : { failure_code: failureCode }),
    ...(work === undefined ? {} : {
      aggregate_revision: work.aggregate_revision,
      document_revision: work.document_revision,
      stage: work.current_stage,
    }),
    runs: detail.runs,
  };
}

/** Project a specific receipt only when it is unambiguous. Multiple shots
 * stay individually addressable by cloud_task_key. */
export function cloudFollowUp(task_id:string, rows:readonly import("@onepix/contracts").CloudTaskSummaryV1[], state:CreationCliStatus) {
  if (state !== "unknown" && state !== "failed" && state !== "pending") return {};
  if (state === "pending" && !rows.some(row=>row.issue==="execution_busy" || row.next_action==="refresh_cloud_status")) return {};
  const candidates=rows.filter(row=>row.next_action && row.next_action!=="inspect" && row.next_action!=="report");
  if (!candidates.length) return rows.some(row=>row.next_action==="report")
    ? {next_action:"report",retry_generation:false} : {};
  const lookup={schema_version:1,task_id};
  if (candidates.length!==1) return {next_action:"cloud-tasks",retry_generation:false,lookup};
  const row=candidates[0]!;
  const refresh=row.next_action==="refresh_cloud_status" || row.next_action==="wait";
  return {next_action:row.next_action,retry_generation:false,
    ...(row.retry_after_ms && {retry_after_ms:row.retry_after_ms}),
    lookup:{...lookup,cloud_task_key:row.cloud_task_key,...(refresh && {refresh:true})}};
}

interface DirectRunFacts {
  status: string;
  checkpoint?: string;
  owner: "free" | "busy" | "unknown";
  provider: string;
  available: boolean;
}

/** A persisted running flag is not proof of a live worker or of provider acceptance. */
export function directRecovery(facts: DirectRunFacts) {
  const {status, checkpoint, owner, provider, available} = facts;
  const uncertain = provider === "dispatched" || provider === "unknown";
  const stopped = ["running","pending","interrupted"].includes(status);
  const action = status === "completed" && available ? "export"
    : stopped && owner === "busy" ? "wait"
    : uncertain ? "reconcile"
    : stopped && owner === "free" && checkpoint && (provider === "succeeded" || provider === "not_recorded") ? "resume"
    : "inspect";
  return {
    next_action: action, local_status:status, execution_owner:owner,
    provider_status:provider, billing_status:"unknown", artifact_available:available,
    ...(checkpoint ? {checkpoint_stage:checkpoint} : {}),
    ...(status==="failed" && checkpoint ? {failed_stage:checkpoint} : {}),
    ...(action==="wait" ? {retry_after_ms:5000} : {}),
    ...(action==="reconcile" ? {automatic_retry:false, hint:"Check the original provider job before authorizing another generation."} : {}),
  };
}

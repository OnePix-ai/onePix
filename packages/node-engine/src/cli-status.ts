import type {TaskSessionDetailViewV1} from "@onepix/contracts";
import type {CreationCliStatus} from "@onepix/agent-execution";
import type { OnePixErrorRecord } from "@onepix/domain";
/** Projection of actual selected work and its retained planning outcome; no new authority. */
export function creationCliStatus(detail:TaskSessionDetailViewV1,planning?:{status:string}):CreationCliStatus{
 const code=detail.creation?.recoverable_status.code;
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

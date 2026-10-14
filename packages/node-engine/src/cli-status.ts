import type {TaskSessionDetailViewV1} from "@onepix/contracts";
import type {CreationCliStatus} from "@onepix/agent-execution";
/** Projection of actual selected work and its retained planning outcome; no new authority. */
export function creationCliStatus(detail:TaskSessionDetailViewV1,planning?:{status:string}):CreationCliStatus{
 const code=detail.creation?.recoverable_status.code;
 if(code==="execution_result_unknown"||code==="model_result_unknown")return "unknown";
 if(code==="awaiting_stage_review")return "awaiting_review";
 if(code==="completed")return "completed";
 if(detail.plan&&(detail.phase==="awaiting_approval"||code==="awaiting_plan_approval"))return "awaiting_plan_approval";
 if(code==="working"||detail.phase==="running"||detail.phase==="planning")return "pending";
 if(planning?.status==="failed"||detail.last_outcome==="failed"||detail.last_outcome==="cancelled")return "failed";
 return "ready";
}

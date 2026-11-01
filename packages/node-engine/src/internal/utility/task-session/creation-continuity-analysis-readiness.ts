import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {CreationDocumentV2} from "@onepix/domain";
import type {CreationStateV2} from "@onepix/application";
import {canonicalCreationValue} from "@onepix/application";
import {providerConfigSnapshotSchema} from "@onepix/model-ports";
import {createHash} from "node:crypto";

/** Read-only eligibility, never a grant or reservation of the original allowance. */
export function requiresCreationContinuityAnalysis(admission:CreationAdmissionV2,document:CreationDocumentV2,state:CreationStateV2):boolean{
 if(document.work_kind!=="video"||!document.continuity?.requirements?.length||document.id!==admission.document.id||state.document.id!==document.id||state.session.task_session_id!==admission.task_session_id)return false;
 const scope=admission.analysis_scope,selected=scope?.selections.vision;
 if(!scope?.modes.includes("video")||!selected||!scope.snapshot||scope.work_id!==document.id||scope.task_session_id!==admission.task_session_id||scope.limits.max_provider_calls<1||scope.limits.max_frames<1)return false;
 const parsed=providerConfigSnapshotSchema.safeParse(scope.snapshot.value);
 if(!parsed.success||parsed.data.snapshot_id!==scope.snapshot.id||createHash("sha256").update(canonicalCreationValue(parsed.data)).digest("hex")!==scope.snapshot.digest||!parsed.data.profiles.some(profile=>profile.enabled&&profile.provider_id===selected.provider_id&&profile.profile_id===selected.profile_id&&profile.models.some(model=>model.model_id===selected.model_id&&model.verified&&model.capabilities.includes("vision"))))return false;
 const operation=state.operations.find(row=>row.id===admission.operation_id);
 if(operation?.status!=="succeeded"||operation.outcome?.status!=="succeeded")return false;
 let calls=BigInt(state.model_calls?.length??0);
 for(const row of state.operations){if(row.status==="cancelled"&&!row.dispatched_at)continue;calls+=BigInt(row.provider_calls?.length??(["creation.compose","asset.analysis"].includes(row.capability)?0:1));}
 const budgets=[admission.budget,admission.parent_allowance,state.parent_allowance].filter(value=>value!==undefined);
 if(budgets.some(budget=>budget.cost_policy?.kind!=="unknown_allowed"||budget.max_calls!==null&&calls+3n>BigInt(budget.max_calls)||budget.max_tool_calls!==undefined&&budget.max_tool_calls!==null&&(state.tool_calls?.length??0)+1>budget.max_tool_calls))return false;
 return true;
}

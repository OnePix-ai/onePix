import {z} from "zod";
import type {AssetWorkspaceCommandV1} from "@onepix/agent-contracts";
import type {CreationResourceExecution} from "../task-session/creation-runner-factory.js";
import {CreationManagementIntentError} from "../resources/resource-management-intent.js";
import {assetManagementReadScopes,requireAssetManagementIntent} from "./management-authority.js";
import {AssetManagementAdmissions,assetManagementSourceTarget,assetManagementTargetScope} from "./management-admission.js";
const reasonSchema=z.enum(["creation_management_direct_intent_required","creation_management_original_evidence_required","creation_management_action_not_authorized","creation_management_direction_not_authorized","creation_management_target_not_identified","creation_management_global_write_denied","creation_management_scope_denied","creation_management_scope_not_requested","asset_source_scope_denied","asset_private_global_publication_required"]);
const rejected=(reason:z.infer<typeof reasonSchema>)=>({schema_version:1 as const,saved:false as const,applied:false as const,rejection:{code:"scope_denied" as const,reason}});
/** Every library effect first persists its human admission. A failed/corrupt read is never proof of absence. */
export async function assetManagementPreAdmissionRejection(input:{command:AssetWorkspaceCommandV1;execution:CreationResourceExecution;admissions:AssetManagementAdmissions;catalog:Parameters<typeof assetManagementSourceTarget>[3]}){
 const {command,execution,admissions,catalog}=input,evidence=execution.management_evidence;
 if(!["copy","edit","archive","restore","import","promote","rebind"].includes(command.operation))return undefined;
 // Binding authenticates the original journal first: absence means no user event, while unreadable evidence throws.
 // Without that event no valid human admission (and therefore no library effect) can have been issued.
 if(!evidence)return rejected("creation_management_original_evidence_required");
 const request={execution,evidence,command,target_scope:assetManagementTargetScope(command,execution.access.task_scope)};
 if(await admissions.read(request))return undefined;
 try{
  const source=await assetManagementSourceTarget(command,assetManagementReadScopes(execution.access.task_scope,execution.original.local_tool_policy),undefined,catalog);
  requireAssetManagementIntent(execution,command,execution.original.local_tool_policy,source);
 }catch(error){
  if(!(error instanceof CreationManagementIntentError))throw error;
  const reason=reasonSchema.safeParse(error.message);if(!reason.success)throw error;
  // Fence a concurrent original admission before describing the operation as unapplied.
  if(await admissions.read(request))return undefined;
  return rejected(reason.data);
 }
 return undefined;
}

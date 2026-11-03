import type {CreationDocumentV2} from "@onepix/domain";
import type {AgentExecutionRequestV1} from "@onepix/agent-planning";
import type {CreationExecutionInputsV1} from "@onepix/agent-contracts";

/** Catalog-only early checks; source authority and exact Workflow slots retain their native owners. */
export function assertCreationContinuityCapabilities(document:CreationDocumentV2,execution:AgentExecutionRequestV1,inputs:CreationExecutionInputsV1):void {
 if(document.work_kind!=="video")return;
 const standard=execution.kind==="standard"?execution.input:execution.kind==="batch"?execution.input.configuration:undefined;
 // Specialized production/animation owners compile their actual routes and references separately.
 if(!standard)return;
 for(const shot of document.shots){
  const scoped=document.continuity?.requirements?.filter(row=>row.shot_ids.includes(shot.id)).flatMap(row=>row.visual_inputs)??[];
  const locked=(shot.continuity?.visuals??[]).filter(row=>document.continuity?.visual_pins.some(pin=>pin.id===row.pin_id&&pin.locked));
  const required=[...new Map([...scoped,...locked].map(row=>[`${row.pin_id}:${row.role}`,row])).values()];
  if(!required.length)continue;
  const planned=standard.authoring?.shots?.find(row=>row.id===shot.id);
  if(!planned)throw Error(`creation_continuity_capability:shot_selection_unavailable:${shot.id}`);
  if(planned.visual_kind!=="video"||planned.source||planned.source_artifact||planned.source_work||planned.animation)continue;
  for(const role of ["first_frame","last_frame"] as const)if(required.filter(row=>row.role===role).length>1)throw Error(`creation_continuity_capability:singular_role_conflict:${shot.id}:${role}`);
  const selection=planned.selection??("mode"in standard.visual?undefined:standard.visual);
  const matches=selection?inputs.capability_catalog.filter(row=>row.provider_id===selection.provider_id&&row.profile_id===selection.profile_id&&row.model_id===selection.model_id&&row.workflow?.workflow_id===selection.workflow_id&&row.capabilities.includes("video")):[];
  if(matches.length!==1)throw Error(`creation_continuity_capability:video_selection_unavailable:${shot.id}`);
  // A Workflow catalog entry intentionally carries no semantic input roles. Its exact
  // retained workflow descriptor remains authoritative for all positional input slots.
  if(selection?.workflow_id)continue;
  const roles=matches[0]!.video_input_roles;
  if(!roles)throw Error(`creation_continuity_capability:video_roles_unknown:${shot.id}`);
  for(const input of required)if(!roles.includes(input.role))throw Error(`creation_continuity_capability:video_role_unsupported:${shot.id}:${input.role}`);
 }
}

import type {CreationDocumentV2} from "@onepix/domain";
import {assertStandardContinuityVideoCapabilities,requiredCreationVisualInputs,type AgentExecutionRequestV1} from "@onepix/agent-planning";
import type {CreationExecutionInputsV1} from "@onepix/agent-contracts";

/** Catalog-only early checks; source authority and exact Workflow slots retain their native owners. */
export function assertCreationContinuityCapabilities(document:CreationDocumentV2,execution:AgentExecutionRequestV1,inputs:CreationExecutionInputsV1):void {
 if(document.work_kind!=="video")return;
 const standard=execution.kind==="standard"?execution.input:execution.kind==="batch"?execution.input.configuration:undefined;
 // Specialized production/animation owners compile their actual routes and references separately.
 if(!standard)return;
 for(const shot of document.shots){
  const required=requiredCreationVisualInputs(document,shot);
  if(required)assertStandardContinuityVideoCapabilities(standard,inputs.capability_catalog,shot.id,required);
 }
}

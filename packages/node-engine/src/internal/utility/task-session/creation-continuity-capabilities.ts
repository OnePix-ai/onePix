import type {CreationDocumentV2} from "@onepix/domain";
import {assertStandardContinuityVideoCapabilities,CreationExecutionInputFailure,requiredCreationVisualInputs,StandardContinuityVideoCapabilityError,type AgentExecutionRequestV1} from "@onepix/agent-planning";
import type {CreationExecutionInputsV1} from "@onepix/agent-contracts";

/** Catalog-only early checks; source authority and exact Workflow slots retain their native owners. */
export function assertCreationContinuityCapabilities(document:CreationDocumentV2,execution:AgentExecutionRequestV1,inputs:CreationExecutionInputsV1):void {
 if(document.work_kind!=="video")return;
 const standard=execution.kind==="standard"?execution.input:execution.kind==="batch"?execution.input.configuration:undefined;
 // Specialized production/animation owners compile their actual routes and references separately.
 if(!standard)return;
 const inputPath=execution.kind==="batch"?["input","configuration"]:["input"];
 for(const [shotIndex,shot] of document.shots.entries()){
  const required=requiredCreationVisualInputs(document,shot);
  if(!required)continue;
  try{assertStandardContinuityVideoCapabilities(standard,inputs.capability_catalog,shot.id,required,shotIndex+1);}
  catch(error){
   if(!(error instanceof StandardContinuityVideoCapabilityError))throw error;
   const authored=standard.authoring?.shots;
   const candidateIndex=authored?.findIndex(row=>row.id===shot.id)??-1;
   const path=error.reason==="singular_role_conflict"||error.reason==="last_frame_requires_first"
    ?["document","shots",shotIndex,"continuity","visuals"]
    :error.reason==="shot_selection_unavailable"?[...inputPath,"authoring","shots"]
    :candidateIndex>=0&&authored?.[candidateIndex]?.selection?[...inputPath,"authoring","shots",candidateIndex,"selection"]
    :[...inputPath,"visual"];
   throw new CreationExecutionInputFailure({schema_version:1,issues:[{code:"invalid_value",path}]},`creation_continuity_capability:${error.reason}`);
  }
 }
}

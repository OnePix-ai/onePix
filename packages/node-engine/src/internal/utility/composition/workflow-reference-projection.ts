import type {z} from "zod";
import {artifactRefSchema,resourceRefSchema,type ArtifactRef,type ResourceRef} from "@onepix/domain";
import {workflowReferenceInputsSchema,type WorkflowReferenceInputs} from "@onepix/model-ports";
export interface WorkflowReferenceInput {parameter:string;kind:"image"|"video"|"audio";artifact?:z.input<typeof artifactRefSchema>|undefined;resource?:z.input<typeof resourceRefSchema>|undefined;}
/** Exact compiled slots, with independent positional arrays; no role-name guessing or artifact/resource casts. */
export function projectWorkflowReferences(raw:WorkflowReferenceInputs|undefined,available:readonly WorkflowReferenceInput[],taskId:string){
 const binding=raw?workflowReferenceInputsSchema.parse(raw):undefined,resources:ResourceRef[]=[],artifacts:ArtifactRef[]=[],used=new Set<number>(),gap={resource:false,artifact:false};
 if(available.length&&!binding)throw Error("workflow_reference_binding_unavailable");
 if(new Set(available.map(input=>input.parameter)).size!==available.length)throw Error("workflow_reference_ambiguous");
 for(const slot of binding?.inputs??[]){
  const index=available.findIndex(input=>input.parameter===slot.parameter);
  if(index<0){if(slot.required)throw Error(`workflow_reference_required:${slot.parameter}`);gap[slot.source]=true;continue;}
  const input=available[index]!;
  if(used.has(index)||gap[slot.source]||slot.media_kind&&slot.media_kind!==input.kind)throw Error("workflow_reference_slot_mismatch");
  if(slot.source==="resource"){
   const reference=resourceRefSchema.parse(input.resource);if(reference.task_id!==taskId||input.artifact&&(input.artifact.task_id!==taskId||input.artifact.kind!==input.kind||input.artifact.digest!==reference.digest))throw Error("workflow_reference_resource_mismatch");resources.push(reference);
  }else{
   const reference=artifactRefSchema.parse(input.artifact);if(reference.task_id!==taskId||reference.kind!==input.kind||input.resource&&(input.resource.task_id!==taskId||input.resource.digest!==reference.digest))throw Error("workflow_reference_artifact_mismatch");artifacts.push(reference);
  }
  used.add(index);
 }
 if(used.size!==available.length)throw Error("workflow_reference_unsupported");
 return {resources,artifacts};
}

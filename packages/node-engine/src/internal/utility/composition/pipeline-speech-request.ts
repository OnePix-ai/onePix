import {projectWorkflowReferences} from "./workflow-reference-projection.js";
import {resourceRefSchema,type ArtifactRef} from "@onepix/domain";
import {z} from "zod";
import {canonicalCreationValue,capabilitySelectionSchema,productionPhaseResultSchema,type ContinuityGenerationSource,type ProductionPlan} from "@onepix/application";
import {lockedNarrationShotIds,type VideoCreationDocumentV2,type PipelineCheckpointV1} from "@onepix/domain";
import {speechConfigurationSchema,type SpeechConfiguration} from "@onepix/model-ports";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
interface SpeechAuthority {
 task_id:string;pipeline_id:"standard"|"asset-based";original:VideoCreationDocumentV2;plan:ProductionPlan;checkpoint:PipelineCheckpointV1;request:unknown;
 configuration?:SpeechConfiguration|undefined;
 workflow_reference_inputs?:import("@onepix/model-ports").WorkflowReferenceInputs|undefined;
 verifySource:(proof:ContinuityGenerationSource,signal:AbortSignal)=>Promise<void>;
}
/** Called only after exact original run/sealed-plan authority; validates the full direct TTS body. */
export async function verifyPipelineSpeechRequest(input:SpeechAuthority,signal:AbortSignal){
 signal.throwIfAborted();const request=z.object({task_id:z.string(),correlation_id:z.string(),selection:capabilitySelectionSchema}).passthrough().parse(input.request),token=/^correlation_([a-z0-9]{24})sp$/u.exec(request.correlation_id)?.[1];
 if(!token||request.task_id!==input.task_id||input.plan.effective.task_id!==input.task_id||input.plan.effective.pipeline_id!==input.pipeline_id)throw Error("pipeline_speech_original_request_mismatch");
 const frame_index=Number.parseInt(input.pipeline_id==="asset-based"?token.slice(0,12):token,36),part_index=input.pipeline_id==="asset-based"?Number.parseInt(token.slice(12),36):0;
 const shot=input.plan.document.shots[frame_index],effective=input.plan.effective.shots[frame_index],original=input.original.shots.find(value=>value.id===shot?.id);
 if(!Number.isSafeInteger(frame_index)||!Number.isSafeInteger(part_index)||!shot||!effective||effective.id!==shot.id||!original||lockedNarrationShotIds(input.plan.document).includes(shot.id))throw Error("pipeline_speech_original_target_mismatch");
 const parts=input.pipeline_id==="standard"?[z.object({frames:z.array(z.object({narration:z.string()}).passthrough())}).passthrough().parse(input.checkpoint.context.storyboard).frames[frame_index]?.narration]:z.array(z.object({narrations:z.array(z.string())}).passthrough()).parse(input.checkpoint.context.scenes)[frame_index]?.narrations;
 if(!parts?.length||parts.some(part=>part===undefined))throw Error("pipeline_speech_original_parts_missing");
 const spoken=shot.narration?.parts??parts as string[];
 if(!same(effective.narration?.parts??parts,spoken)||effective.text!==spoken.join(" "))throw Error("pipeline_speech_sealed_narration_mismatch");
 const text=input.pipeline_id==="standard"?spoken.join(" "):spoken[part_index];if(!text)throw Error("pipeline_speech_part_mismatch");
 const pin=input.plan.document.continuity?.voice_pins.find(pin=>pin.id===shot.continuity?.voice_pin_id),originalPin=input.original.continuity?.voice_pins.find(pin=>pin.id===original.continuity?.voice_pin_id);
 let speech:{selection:unknown;voice_id:string;speed:number;reference_audio?:unknown;reference_artifact?:ArtifactRef};
 if(pin){
  if(!originalPin||!same(pin,originalPin)||shot.continuity?.voice_pin_id!==original.continuity?.voice_pin_id)throw Error("pipeline_speech_original_pin_mismatch");
  const config=speechConfigurationSchema.parse(input.configuration);
  if(!same(request.selection,pin.selection)||!config.custom_voice_id_allowed&&!config.voice_ids?.includes(pin.voice_id)||pin.speed<config.speed.min||pin.speed>config.speed.max||pin.reference_audio&&!config.reference_audio)throw Error("pipeline_speech_retained_configuration_mismatch");
  speech={selection:pin.selection,voice_id:pin.voice_id,speed:pin.speed};
  if(pin.reference_audio){
   const prepared=productionPhaseResultSchema.parse(input.checkpoint.context.production_preparation),proofs=prepared.continuity_sources?.filter(proof=>proof.selection.target.role==="continuity"&&proof.selection.target.shot_id===shot.id&&proof.selection.target.pin_id===pin.id&&proof.selection.target.input_role==="reference_audio"&&same(proof.selection.original,pin.reference_audio))??[];
   if(proofs.length!==1)throw Error("pipeline_speech_original_reference_missing");await input.verifySource(proofs[0]!,signal);speech.reference_audio=proofs[0]!.resource;speech.reference_artifact=proofs[0]!.artifact;
  }
 }else{
  if(originalPin)throw Error("pipeline_speech_original_pin_missing");
  const saved=z.object({selection:capabilitySelectionSchema,voice_id:z.string(),speed:z.number(),reference_audio:z.unknown().nullable()}).passthrough().parse(input.checkpoint.context.input&&typeof input.checkpoint.context.input==="object"&&!Array.isArray(input.checkpoint.context.input)?input.checkpoint.context.input.speech:undefined);
  speech={selection:saved.selection,voice_id:saved.voice_id,speed:saved.speed,...(saved.reference_audio===null?{}:{reference_audio:saved.reference_audio})};
 }
 const correlation_id=`correlation_${input.pipeline_id==="standard"?frame_index.toString(36).padStart(24,"0"):`${frame_index.toString(36).padStart(12,"0")}${part_index.toString(36).padStart(12,"0")}`}sp`;
 const direct={budget:{max_duration_seconds:3600,max_text_characters:20000},correlation_id,format:"wav",speed:speech.speed,task_id:input.task_id,text,voice:speech.voice_id,selection:speech.selection,...(speech.reference_audio===undefined?{}:{reference_audio:speech.reference_audio})};
 let expected:unknown=direct;
 if(request.selection.workflow_id){
  if(!input.workflow_reference_inputs)throw Error("pipeline_speech_workflow_binding_missing");
  const refs=projectWorkflowReferences(input.workflow_reference_inputs,speech.reference_audio===undefined?[]:[{parameter:"reference_audio",kind:"audio",resource:resourceRefSchema.parse(speech.reference_audio),artifact:speech.reference_artifact}],input.task_id);
  expected={...refs,correlation_id,selection:speech.selection,task_id:input.task_id,parameters:{operation:"speech",format:"wav",speed:speech.speed,text,voice_id:speech.voice_id,...(input.pipeline_id==="standard"?{frame_index}:{})}};
 }
 if(!same(input.request,expected))throw Error("pipeline_speech_exact_request_mismatch");signal.throwIfAborted();return {frame_index,part_index,shot_id:shot.id};
}

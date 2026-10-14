import {canonicalCreationValue} from "@onepix/application";
import {voiceIdSchema} from "@onepix/model-ports";
import {validateContinuityPreparation,type ProductionPhaseResult,type ProductionPlan,type ContinuityGenerationOutcome} from "@onepix/application";
import type {ResourceRef} from "@onepix/domain";
type Context={task_id:string;production_preparation?:ProductionPhaseResult|undefined;production_plan?:ProductionPlan|undefined};
export function continuityVisualProjection(context:Context,shotId:string,supported:readonly string[]){
 const raw=context.production_preparation?.continuity_sources;
 if(!context.production_plan){if(raw?.length)throw Error("continuity_sealed_plan_required");return {inputs:[],outcomes:[]} as {inputs:{kind:"reference_image"|"first_frame"|"last_frame";resource:ResourceRef}[];outcomes:ContinuityGenerationOutcome[]};}
 const document=context.production_plan.document,proofs=validateContinuityPreparation(document,raw,context.task_id),inputs:{kind:"reference_image"|"first_frame"|"last_frame";resource:ResourceRef}[]=[],outcomes:ContinuityGenerationOutcome[]=[];
 for(const proof of proofs){const target=proof.selection.target;if(target.role!=="continuity"||target.shot_id!==shotId||target.input_role==="reference_audio")continue;
  const pin=document.continuity!.visual_pins.find(pin=>pin.id===target.pin_id)!;
  if(!supported.includes(target.input_role)){
   if(pin.locked)throw Error(`continuity_required_role_unsupported:${shotId}:${pin.id}:${target.input_role}`);
   outcomes.push({shot_id:shotId,pin_id:pin.id,role:target.input_role,status:"unsupported",reason:`The retained capability does not support ${target.input_role}`});continue;
  }
  if(!inputs.some(input=>input.kind===target.input_role&&input.resource.id===proof.resource.id))inputs.push({kind:target.input_role,resource:proof.resource});
  outcomes.push({shot_id:shotId,pin_id:pin.id,role:target.input_role,status:"applied",resource:proof.resource});
 }
 return {inputs,outcomes};
}

export function continuityVoicePin(context:Context,shotId:string){
 if(!context.production_plan){if(context.production_preparation?.draft.continuity?.voice_pins.length)throw Error("continuity_sealed_plan_required");return undefined;}
 const document=context.production_plan.document;validateContinuityPreparation(document,context.production_preparation?.continuity_sources,context.task_id);
 const shot=document.shots.find(shot=>shot.id===shotId);return document.continuity?.voice_pins.find(pin=>pin.id===shot?.continuity?.voice_pin_id);
}
export function continuitySpeechProjection(context:Context,shotId:string,descriptor:{selection:unknown;speech_configuration?:import("@onepix/model-ports").SpeechConfiguration|undefined}){
 const pin=continuityVoicePin(context,shotId),outcomes:ContinuityGenerationOutcome[]=[];
 if(!pin)return {speech:undefined,outcomes};
 const configuration=descriptor.speech_configuration;
 const supported=canonicalCreationValue(descriptor.selection)===canonicalCreationValue(pin.selection)&&configuration&&voiceIdSchema.safeParse(pin.voice_id).success&&(configuration.custom_voice_id_allowed||configuration.voice_ids?.includes(pin.voice_id))&&pin.speed>=configuration.speed.min&&pin.speed<=configuration.speed.max&&(!pin.reference_audio||configuration.reference_audio);
 if(!supported){
  if(pin.locked)throw Error(`continuity_required_voice_unsupported:${shotId}:${pin.id}`);
  outcomes.push({shot_id:shotId,pin_id:pin.id,role:"voice",status:"unsupported",reason:"The retained speech capability cannot represent the selected voice, speed or reference audio"});return {speech:undefined,outcomes};
 }
 const proof=context.production_preparation?.continuity_sources?.find(proof=>proof.selection.target.role==="continuity"&&proof.selection.target.shot_id===shotId&&proof.selection.target.pin_id===pin.id&&proof.selection.target.input_role==="reference_audio");
 if(pin.reference_audio&&!proof)throw Error("continuity_voice_reference_missing");
 outcomes.push({shot_id:shotId,pin_id:pin.id,role:"voice",status:"applied",...(proof?{resource:proof.resource}:{})});
 return {speech:{selection:pin.selection,voice_id:pin.voice_id,speed:pin.speed,reference_audio:proof?.resource??null},outcomes};
}

export function continuityWorkflowProjection(context:Context,shotId:string,binding:import("@onepix/model-ports").WorkflowReferenceInputs|undefined){
 const slots=binding?.inputs??[],projection=continuityVisualProjection(context,shotId,slots.filter(slot=>!slot.media_kind||slot.media_kind==="image").map(slot=>slot.parameter));
 const resources:ResourceRef[]=[],artifacts:import("@onepix/domain").ArtifactRef[]=[],used=new Set<number>(),gap={resource:false,artifact:false};
 if(!projection.inputs.length)return {resources,artifacts,outcomes:projection.outcomes};
 for(const slot of slots){
  const index=projection.inputs.findIndex((input,index)=>!used.has(index)&&input.kind===slot.parameter&&(!slot.media_kind||slot.media_kind==="image"));
  if(index<0){if(slot.required)throw Error(`continuity_workflow_required_slot_missing:${slot.parameter}`);gap[slot.source]=true;continue;}
  if(gap[slot.source])throw Error(`continuity_workflow_positional_gap:${slot.parameter}`);
  const input=projection.inputs[index]!,proof=context.production_preparation!.continuity_sources!.find(proof=>proof.resource.id===input.resource.id&&proof.selection.target.role==="continuity"&&proof.selection.target.shot_id===shotId&&proof.selection.target.input_role===input.kind)!;
  used.add(index);if(slot.source==="resource")resources.push(input.resource);else artifacts.push(proof.artifact);
 }
 const outcomes=projection.outcomes.map(outcome=>{
  if(outcome.status!=="applied"||!outcome.resource)return outcome;
  const index=projection.inputs.findIndex(input=>input.resource.id===outcome.resource!.id&&input.kind===outcome.role);
  if(used.has(index))return outcome;
  const pin=context.production_plan!.document.continuity!.visual_pins.find(pin=>pin.id===outcome.pin_id)!;
  if(pin.locked)throw Error(`continuity_required_role_unsupported:${shotId}:${pin.id}:${outcome.role}`);
  return {shot_id:shotId,pin_id:pin.id,role:outcome.role,status:"unsupported" as const,reason:"The retained workflow has no remaining exact input slot"};
 });
 return {resources,artifacts,outcomes};
}

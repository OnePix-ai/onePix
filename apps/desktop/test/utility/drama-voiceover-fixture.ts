import {creationAdmissionIdentity,type CreationAdmissionV2} from "@onepix/agent-contracts";
import {shortDramaPipelineInputSchema} from "@onepix/application";
import {productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";

/** Test authoring only: the actual native owners must still verify every generated fact. */
export function configureVoiceoverFixture(admission:CreationAdmissionV2,options:{category?:"human"|"animal";threeLines?:boolean;look?:"cartoon"|"photorealistic";requiredMotion?:boolean}={}){
 if("kind"in admission.request||admission.request.pipeline_id!=="short-drama"||admission.document.work_kind!=="video")throw Error("Original short-drama fixture required");
 const input=shortDramaPipelineInputSchema.parse(admission.request.input),both=input.shots[0]!;
 input.video={...input.video,dialogue_route:"voiceover",route_id:"first-frame"};delete input.video.postprocess;
 for(const shot of input.shots){shot.visible_instance_ids=structuredClone(both.visible_instance_ids);shot.views=structuredClone(both.views);shot.start_states=structuredClone(both.start_states);shot.end_states=structuredClone(both.end_states);}
 if(options.category==="animal")for(const row of input.asset_preparation.plan.assets)if(row.definition.category!=="scene"){
  row.definition.category="animal";row.definition.description=`${options.look??"cartoon"} ${row.definition.asset_id==="A"?"cat":"dog"}; retain this animal's identity in the shared scene`;
 }
 if(options.threeLines){
  if(input.screenplay.kind!=="inline")throw Error("Inline fixture screenplay required");
  const scene=input.screenplay.value.scenes[0]!,first=scene.utterances[0]!,second=scene.utterances[1]!,last={...structuredClone(first),utterance_id:`${first.utterance_id}_reply`,text:"好的，一起出发。"};scene.utterances=[first,second,last];
  input.shots.forEach((shot,index)=>{const line=scene.utterances[index]!;shot.dialogue_cues=[{utterance_id:line.utterance_id,delivery:"on_screen"}];shot.speaker_targets=[];shot.duration_policy="auto";delete shot.duration_frames;});
 }
 for(const requirement of admission.document.continuity?.requirements??[])requirement.shot_ids=input.shots.map(shot=>shot.shot_id);
 if(options.requiredMotion){admission.document.timeline.clips=[];admission.document.shots=input.shots.map(shot=>({id:shot.shot_id,intent:shot.action,duration_frames:90,candidates:[],locked:{visual:false,duration:false,caption:false},visual_requirement:{motion:"required",description:`Retain actual motion for ${shot.shot_id}`}}));}
 input.work={id:admission.document.id,revision:admission.document.revision,digest:productionDigest(admission.document)};
 admission.request.input=JSON.parse(JSON.stringify(input));admission.input_digest=productionDigest(admission.request);admission.identity_digest=productionDigest(creationAdmissionIdentity(admission));
 return input;
}

import {z} from "zod";
import {artifactRefSchema,resourceRefSchema,taskIdSchema,productionIdSchema,productionSnapshotSchema,screenplaySchema,exactMediaTimingSchema,exactSourceRangeFits,type ArtifactRef,type ResourceRef} from "@onepix/domain";
import {productionCapabilityPlanSchema,compileProductionCapabilityPlan} from "./production-capability-plan.js";
import {productionStyleProjectionSchema} from "./production-style.js";
import {dialogueClockSchema} from "./dialogue-clock.js";
import {performanceDrivingAudioReceiptSchema,silentPerformanceDrivingReceiptSchema} from "./dialogue-driving-contracts.js";
import {resolveShotDialogue,resolveMeasuredShotDialogue} from "./shot-dialogue.js";
import {productionValueDigest} from "./production-references.js";
import {canonicalCreationValue} from "./canonical-value.js";
import {dramaVideoNodeId} from "./drama-video-node.js";
import {selectDramaVideoCandidate,dramaVideoFallbackDecisionSchema,type DramaVideoPrimaryOutcome} from "./drama-video-candidate.js";
export const dramaVideoInputSchema=z.object({schema_version:z.literal(2),operation_id:z.string().min(1).max(128),task_id:taskIdSchema,snapshot:resourceRefSchema,shot_id:productionIdSchema,route:z.enum(["silent","native","postprocess","voiceover"])}).strict();
export type DramaVideoInputV2=z.input<typeof dramaVideoInputSchema>;
export const dramaVideoBundleSchema=z.object({snapshot:productionSnapshotSchema,screenplay:screenplaySchema,clock:dialogueClockSchema,capability_plan:productionCapabilityPlanSchema,style:productionStyleProjectionSchema.refine(value=>value.purpose==="shot-video")}).strict();
export type DramaVideoBundleV2=z.infer<typeof dramaVideoBundleSchema>;
const media=z.object({artifact:artifactRefSchema,resource:resourceRefSchema,media_type:z.string().min(1).max(128),byte_count:z.number().int().positive().max(512*1024*1024)}).strict();
/** Storyboard composition intent. This does not certify identity or lip motion in provider output. */
export const dialogueInputTargetSchema=z.object({schema_version:z.literal(1),shot_id:productionIdSchema,slot:z.enum(["left","right"]),instance_id:productionIdSchema,storyboard:artifactRefSchema.refine(row=>row.kind==="image"),storyboard_receipt:resourceRefSchema,width:z.number().int().positive().max(16384),height:z.number().int().positive().max(16384),frame_index:z.literal(0),source:z.literal("storyboard-layout")}).strict();
export type DialogueInputTargetV1=z.infer<typeof dialogueInputTargetSchema>;
const drivingTrack=media.extend({target:dialogueInputTargetSchema,media_type:z.literal("audio/wav"),receipt:resourceRefSchema,value:z.union([performanceDrivingAudioReceiptSchema,silentPerformanceDrivingReceiptSchema])}).strict();
export const preparedDrivingSchema=z.discriminatedUnion("kind",[z.object({kind:z.literal("none")}).strict(),z.object({kind:z.literal("single"),track:drivingTrack}).strict(),z.object({kind:z.literal("dual"),left:drivingTrack,right:drivingTrack}).strict()]);
export type PreparedDrivingV2=z.infer<typeof preparedDrivingSchema>;
export const dramaVideoPreparedInputsSchema=z.object({schema_version:z.literal(2),first_frame:media.extend({width:z.number().int().positive().max(16384),height:z.number().int().positive().max(16384)}).strict(),driving:preparedDrivingSchema}).strict();
export type DramaVideoPreparedInputsV2=z.infer<typeof dramaVideoPreparedInputsSchema>;
export interface DramaVideoRequestV1 {readonly key:string;readonly kind:"direct"|"workflow";readonly request:Record<string,unknown>;}
const requestProof=z.object({key:z.string().regex(/^drama_[a-f0-9]{64}$/u),kind:z.enum(["direct","workflow"]),request_digest:z.string().regex(/^[a-f0-9]{64}$/u),receipt:resourceRefSchema}).strict();
export const dramaVideoReceiptSchema=z.object({schema_version:z.literal(2),id:z.string().regex(/^drama_[a-f0-9]{64}$/u),task_id:taskIdSchema,operation_id:z.string().min(1).max(128),snapshot:resourceRefSchema,shot_id:productionIdSchema,route:dramaVideoInputSchema.shape.route,fallback:dramaVideoFallbackDecisionSchema.optional(),storyboard:artifactRefSchema,driving:preparedDrivingSchema,requested_native_duration_seconds:z.number().int().positive().max(120),output:artifactRefSchema.refine(ref=>ref.kind==="video"),timing:exactMediaTimingSchema,range:z.object({source_in_frame:z.literal(0),duration_frames:z.number().int().positive().max(3600),fps:dialogueClockSchema.shape.output.shape.fps}).strict(),requests:z.array(requestProof).min(1).max(2),canonical_dialogue:z.array(z.object({utterance_id:productionIdSchema,canonical_audio:artifactRefSchema.refine(ref=>ref.kind==="audio")}).strict()).max(64),provider_audio:z.enum(["discard","preserve"]),visual_assessment:z.literal("not-assessed"),supplement:resourceRefSchema.optional()}).strict()
 .refine(value=>!value.supplement||(value.route==="voiceover"||value.route==="silent")&&
  value.driving.kind==="none"&&!value.fallback&&value.supplement.task_id===value.task_id&&
  value.requests.length===1&&value.requests[0]!.kind==="direct","drama_video_supplement_scope");
export type DramaVideoReceiptV2=z.infer<typeof dramaVideoReceiptSchema>;
export interface DramaVideoPort {produce(input:DramaVideoInputV2,signal:AbortSignal):Promise<DramaVideoReceiptV2>;}
export interface DramaVideoPorts {
 load(input:DramaVideoInputV2,signal:AbortSignal):Promise<unknown>;
 assertCurrent(input:DramaVideoInputV2,bundle:DramaVideoBundleV2,signal:AbortSignal):Promise<void>;
 read(key:string,signal:AbortSignal):Promise<unknown|undefined>;
 retain(key:string,receipt:DramaVideoReceiptV2):Promise<void>;
 prepareInputs(input:DramaVideoInputV2,bundle:DramaVideoBundleV2,key:string,signal:AbortSignal):Promise<unknown>;
 readPrimaryOutcome?(primary:{key:string;request?:Record<string,unknown>},signal:AbortSignal):Promise<DramaVideoPrimaryOutcome>;
 generate(input:DramaVideoRequestV1,signal:AbortSignal):Promise<{artifact:ArtifactRef;receipt:ResourceRef}>;
 materializeVideo(artifact:ArtifactRef,signal:AbortSignal):Promise<z.infer<typeof media>>;
 probe(artifact:ArtifactRef,signal:AbortSignal):Promise<z.input<typeof exactMediaTimingSchema>>;
}
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
export class DramaVideoService implements DramaVideoPort {
 private readonly ports: DramaVideoPorts;

 constructor(ports: DramaVideoPorts) {
  this.ports = ports;
 }

 async produce(raw:unknown,signal:AbortSignal):Promise<DramaVideoReceiptV2>{
  const input=dramaVideoInputSchema.parse(raw);signal.throwIfAborted();
  const bundle=dramaVideoBundleSchema.parse(await this.ports.load(input,signal)),{snapshot,screenplay,clock,capability_plan:plan}=bundle;
  const performance=snapshot.performances.find(row=>row.shot_id===input.shot_id),board=snapshot.storyboards.find(row=>row.shot_id===input.shot_id),shot=clock.shots.find(row=>row.shot_id===input.shot_id),base=plan.nodes.find(row=>row.requirement.id===dramaVideoNodeId(input.shot_id,"base")),lip=plan.nodes.find(row=>row.requirement.id===dramaVideoNodeId(input.shot_id,"lip-sync"));
  if(input.task_id!==input.snapshot.task_id||input.snapshot.digest!==await productionValueDigest(snapshot,true)||snapshot.screenplay.task_id!==input.task_id||snapshot.screenplay.digest!==await productionValueDigest(screenplay,true)||snapshot.capability_plan.digest!==await productionValueDigest(plan,true)||snapshot.clock.digest!==await productionValueDigest(clock,true)||!performance||!board||!shot||!base)throw Error("drama_video_frozen_input_mismatch");
  const rows=await resolveMeasuredShotDialogue(resolveShotDialogue(performance,screenplay,snapshot.characters,shot.native_audio?"original":snapshot.dialogue_mode==="voiceover"?"voiceover":input.route==="postprocess"?"postprocess":"native"),input.shot_id,clock,snapshot.dialogue);
  if(rows.some(row=>row.binding.canonical_audio.task_id!==input.task_id||row.binding.generation_receipt.task_id!==input.task_id))throw Error("drama_video_speaker_mismatch");
  const onScreen=rows.filter(row=>row.cue.delivery==="on_screen"),voiceover=snapshot.dialogue_mode==="voiceover",route=!rows.length?"silent":voiceover||!onScreen.length?"voiceover":base.requirement.lip_sync?"native":lip?"postprocess":undefined;
  if(route!==input.route)throw Error("drama_video_route_changed");
  const baseRoute=base.descriptor.routes.find(row=>row.id===base.route_id),requiresDriving=route==="native"||route==="postprocess",dual=route==="native"&&baseRoute?.lip_sync==="first-frame-dual-driving-audio";
  if(!requiresDriving&&(base.requirement.lip_sync||lip||baseRoute?.lip_sync!=="none"))throw Error("drama_video_voiceover_capability_mismatch");
  if(requiresDriving&&(dual?performance.speaker_targets.length!==2||!same(base.requirement.driven_instances?.map(({slot,instance_id})=>({slot,instance_id})).sort((a,b)=>a.slot.localeCompare(b.slot)),performance.speaker_targets.slice().sort((a,b)=>a.slot.localeCompare(b.slot))):performance.speaker_targets.length!==1))throw Error("drama_video_target_capacity");
  await this.ports.assertCurrent(input,bundle,signal);
  const key=`drama_${await productionValueDigest(["drama-video-v2",input])}`,range={source_in_frame:0 as const,duration_frames:shot.duration_frames,fps:clock.output.fps},canonical=rows.map(row=>({utterance_id:row.cue.utterance_id,canonical_audio:row.binding.canonical_audio}));
  const fallback=plan.nodes.find(row=>row.requirement.id===dramaVideoNodeId(input.shot_id,"fallback"));
  if(fallback&&(route!=="native"||!dual||!this.ports.readPrimaryOutcome))throw Error("drama_video_fallback_authority_required");
  let candidate=selectDramaVideoCandidate(base,fallback,shot,clock.output.fps);
  let duration=candidate.duration_seconds;
  const primaryDuration=baseRoute?.duration_seconds.filter(seconds=>BigInt(seconds)*BigInt(clock.output.fps.numerator)>=BigInt(shot.duration_frames)*BigInt(clock.output.fps.denominator)).sort((a,b)=>a-b)[0];
  if(!baseRoute?.duration_parameter||base.requirement.selection.workflow_id)throw Error("drama_video_duration_mapping_unavailable");
  if(base.requirement.output_size&&!same(base.requirement.output_size,{width:clock.output.width,height:clock.output.height}))throw Error("drama_video_frozen_input_mismatch");
  const expectedRequests=async()=>Promise.all((route==="postprocess"?[["base","direct"],["lip-sync","workflow"]]:[[candidate.call_role,"direct"]]).map(async([role,kind])=>({key:`drama_${await productionValueDigest([key,role])}`,kind})));
  const validateDriving=async(driving:PreparedDrivingV2,code:string,dimensions?:{width:number;height:number})=>{
   if(driving.kind!==(requiresDriving?dual?"dual":"single":"none"))throw Error(code);
   const tracks=driving.kind==="none"?[]:driving.kind==="single"?[driving.track]:[driving.left,driving.right];
   for(const [index,track]of tracks.entries()){
    const target=performance.speaker_targets.find(row=>row.instance_id===track.target.instance_id),character=snapshot.characters.find(row=>row.instance_id===track.target.instance_id),proof=track.value;
    if(!target||!character||!same(track.target,{schema_version:1,shot_id:shot.shot_id,...target,storyboard:board.media,storyboard_receipt:board.generation_receipt,width:dimensions?.width??track.target.width,height:dimensions?.height??track.target.height,frame_index:0,source:"storyboard-layout"})||dual&&track.target.slot!==(index===0?"left":"right")||track.target.storyboard.task_id!==input.task_id||track.target.storyboard_receipt.task_id!==input.task_id||track.artifact.kind!=="audio"||track.artifact.task_id!==input.task_id||track.resource.task_id!==input.task_id||track.resource.digest!==track.artifact.digest||proof.output_digest!==track.artifact.digest||proof.task_id!==input.task_id||proof.character_binding_digest!==await productionValueDigest(character)||proof.role_id!==character.role_id||proof.instance_id!==character.instance_id||proof.shot_id!==shot.shot_id||proof.start_frame!==shot.start_frame||proof.duration_frames!==shot.duration_frames||proof.output_samples!==shot.driving_samples||!same(proof.fps,clock.output.fps)||track.receipt.task_id!==input.task_id||track.receipt.digest!==await productionValueDigest(proof,true))throw Error(code);
    const expected=onScreen.filter(row=>row.character.instance_id===target.instance_id).map(row=>({utterance_id:row.cue.utterance_id,source_digest:row.binding.canonical_audio.digest,offset_samples:row.placement.offset_samples,speech_samples:row.binding.measurement.samples}));
    if(!same(proof.cues,expected)||proof.algorithm!==(expected.length?"dialogue-performance-audio-2":"dialogue-silent-performance-1"))throw Error(code);
   }
  };
  const outcome=async(request?:Record<string,unknown>)=>{if(!fallback)return undefined;signal.throwIfAborted();await this.ports.assertCurrent(input,bundle,signal);return this.ports.readPrimaryOutcome!({key:`drama_${await productionValueDigest([key,"base"])}`,...(request?{request}:{})},signal);};
  const selectOutcome=(original:DramaVideoPrimaryOutcome|undefined)=>{
   if(original?.kind==="failed-unavailable")throw Error("drama_video_primary_failed_unavailable");
   if(original?.kind==="eligible-refusal")candidate=selectDramaVideoCandidate(base,fallback,shot,clock.output.fps,original.primary);
   else if(candidate.call_role==="fallback"&&original?.kind!=="absent")throw Error("drama_video_original_primary_recovery_required");
   duration=candidate.duration_seconds;
  };
  const cached=await this.ports.read(key,signal);
  if(cached){
   const receipt=dramaVideoReceiptSchema.parse(cached);selectOutcome(await outcome());const expected=await expectedRequests();
   if(receipt.id!==key||receipt.provider_audio!==(shot.native_audio?"preserve":"discard")||receipt.task_id!==input.task_id||receipt.operation_id!==input.operation_id||!same(receipt.snapshot,input.snapshot)||receipt.shot_id!==input.shot_id||receipt.route!==input.route||!same(receipt.range,range)||receipt.output.task_id!==input.task_id||!same(receipt.storyboard,board.media)||!same(receipt.canonical_dialogue,canonical)||receipt.requested_native_duration_seconds!==duration||receipt.requests.length!==expected.length||!same(receipt.fallback,candidate.decision)||receipt.requests.some((proof,index)=>proof.key!==expected[index]?.key||proof.kind!==expected[index]?.kind||proof.receipt.task_id!==input.task_id))throw Error("drama_video_cached_receipt_mismatch");
   await validateDriving(receipt.driving,"drama_video_cached_receipt_mismatch");
   const timing=exactMediaTimingSchema.parse(await this.ports.probe(receipt.output,signal));if(!exactSourceRangeFits(timing,range))throw Error("drama_video_source_too_short");if(!same(receipt.timing,timing))throw Error("drama_video_cached_receipt_mismatch");await this.ports.assertCurrent(input,bundle,signal);return receipt;
  }
  const prepared=dramaVideoPreparedInputsSchema.parse(await this.ports.prepareInputs(input,bundle,key,signal));
  const assertMedia=(value:z.infer<typeof media>,kind:ArtifactRef["kind"])=>{if(value.artifact.kind!==kind||value.artifact.task_id!==input.task_id||value.resource.task_id!==input.task_id||value.resource.digest!==value.artifact.digest)throw Error("drama_video_media_binding_mismatch");};
  assertMedia(prepared.first_frame,"image");if(!same(prepared.first_frame.artifact,board.media)||prepared.driving.kind!==(requiresDriving?dual?"dual":"single":"none"))throw Error("drama_video_storyboard_or_driving_mismatch");
  await validateDriving(prepared.driving,"drama_video_driving_clock_mismatch",prepared.first_frame);
  const proofs:DramaVideoReceiptV2["requests"]=[],correlation=async(role:string)=>`correlation_${(await productionValueDigest([key,role])).slice(0,26)}`;
  const validate=(node:typeof base,inputs:z.infer<typeof media>[],roles:string[],nativeDuration?:number)=>compileProductionCapabilityPlan({schema_version:1,work_kind:"short_drama",provider_snapshot_digest:plan.provider_snapshot_digest,planning_cost_microunits:plan.planning_cost_microunits,capabilities:[{selection:node.requirement.selection,descriptor:node.descriptor}],requirements:[{...node.requirement,input_phase:"dispatch",...(nativeDuration?{duration_seconds:nativeDuration}:{}),media:inputs.map((value,index)=>({role:roles[index],media_type:value.media_type,byte_count:value.byte_count}))}]});
  const generate=async(kind:"direct"|"workflow",role:string,request:Record<string,unknown>)=>{await this.ports.assertCurrent(input,bundle,signal);signal.throwIfAborted();const nodeKey=`drama_${await productionValueDigest([key,role])}`,result=await this.ports.generate({key:nodeKey,kind,request},signal);if(result.artifact.task_id!==input.task_id||result.artifact.kind!=="video"||result.receipt.task_id!==input.task_id)throw Error("drama_video_original_result_mismatch");proofs.push({key:nodeKey,kind,request_digest:await productionValueDigest(request),receipt:result.receipt});return result.artifact;};
  const driving=prepared.driving,nativeTracks=route!=="native"||driving.kind==="none"?[]:driving.kind==="single"?[driving.track]:[driving.left,driving.right],nativeInputs=[prepared.first_frame,...nativeTracks],nativeRoles=["first_frame",...(nativeTracks.length===2?["driving_audio_left","driving_audio_right"]:nativeTracks.length?["driving_audio"]:[])];
  const requestFor=async(node:typeof base,role:string,seconds:number)=>dramaVideoDirectRequest(input,bundle,node,prepared,seconds,await correlation(role));
  const primaryRequest=await requestFor(base,"base",primaryDuration??Math.ceil(shot.duration_frames*clock.output.fps.denominator/clock.output.fps.numerator));
  selectOutcome(await outcome(primaryRequest));
  const executeCandidate=async()=>{validate(candidate.node,nativeInputs,nativeRoles,duration);return generate("direct",candidate.call_role,await requestFor(candidate.node,candidate.call_role,duration));};
  let output;
  try{output=await executeCandidate();}catch(error){if(candidate.call_role!=="base"||!fallback||signal.aborted)throw error;const original=await outcome(primaryRequest);if(original?.kind!=="eligible-refusal")throw error;selectOutcome(original);output=await executeCandidate();}
  let timing=exactMediaTimingSchema.parse(await this.ports.probe(output,signal.aborted?new AbortController().signal:signal));if(!exactSourceRangeFits(timing,range))throw Error("drama_video_source_too_short");
  if(route==="postprocess"){
   const mapped=media.parse(await this.ports.materializeVideo(output,signal));assertMedia(mapped,"video");if(!same(mapped.artifact,output)||!lip||driving.kind!=="single")throw Error("drama_video_postprocess_source_mismatch");const workflow=lip.descriptor.workflow_binding;if(!workflow||workflow.workflow_id!==lip.requirement.selection.workflow_id||lip.descriptor.routes.find(row=>row.id===lip.route_id)?.lip_sync!=="video-driving-audio")throw Error("drama_video_postprocess_unavailable");validate(lip,[mapped,driving.track],["source_video","driving_audio"]);
   const resources:ResourceRef[]=[],artifacts:ArtifactRef[]=[];for(const slot of workflow.inputs){const source=slot.role==="source_video"?mapped:driving.track;if(slot.source==="resource")resources.push(source.resource);else artifacts.push(source.artifact);}
   output=await generate("workflow","lip-sync",{task_id:input.task_id,correlation_id:await correlation("lip-sync"),selection:lip.requirement.selection,parameters:{},resources,artifacts});timing=exactMediaTimingSchema.parse(await this.ports.probe(output,signal.aborted?new AbortController().signal:signal));if(!exactSourceRangeFits(timing,range))throw Error("drama_video_source_too_short");
  }
  const receipt=dramaVideoReceiptSchema.parse({schema_version:2,id:key,task_id:input.task_id,operation_id:input.operation_id,snapshot:input.snapshot,shot_id:input.shot_id,route:input.route,...(candidate.decision?{fallback:candidate.decision}:{}),storyboard:board.media,driving:prepared.driving,requested_native_duration_seconds:duration,output,timing,range,requests:proofs,canonical_dialogue:canonical,provider_audio:shot.native_audio?"preserve":"discard",visual_assessment:"not-assessed"});await this.ports.retain(key,receipt);signal.throwIfAborted();await this.ports.assertCurrent(input,bundle,signal);return receipt;
 }
}

/** Canonical native request projection is shared by live production and read-only host verification. */
export function dramaVideoDirectRequest(input:DramaVideoInputV2,bundle:DramaVideoBundleV2,node:DramaVideoBundleV2["capability_plan"]["nodes"][number],prepared:DramaVideoPreparedInputsV2,duration:number,correlation_id:string):Record<string,unknown>{
 const performance=bundle.snapshot.performances.find(row=>row.shot_id===input.shot_id)!,route=node.descriptor.routes.find(row=>row.id===node.route_id);if(!route?.duration_parameter)throw Error("drama_video_duration_mapping_unavailable");
 const original=bundle.clock.shots.find(shot=>shot.shot_id===input.shot_id)?.native_audio;
 const lines=bundle.screenplay.scenes.flatMap(scene=>scene.utterances);
 const sound=original?"\nGenerate synchronized original sound. Speak only these lines in order: "+JSON.stringify(performance.dialogue_cues.map(cue=>{
  const line=lines.find(row=>row.utterance_id===cue.utterance_id)!;
  return {role:line.role_id,delivery:cue.delivery,text:line.text};
 })):"";
 const tracks=input.route!=="native"||prepared.driving.kind==="none"?[]:prepared.driving.kind==="single"?[prepared.driving.track]:[prepared.driving.left,prepared.driving.right],roles=tracks.length===2?["driving_audio_left","driving_audio_right"]:tracks.length?["driving_audio"]:[];
 return{task_id:input.task_id,correlation_id,selection:node.requirement.selection,width:bundle.clock.output.width,height:bundle.clock.output.height,prompt:`Preserve the selected storyboard and character identity. ${performance.action}\nGaze: ${performance.gaze}\n${bundle.style.prompt}${sound}`,parameters:{...route.request_parameters,...(original&&typeof route.request_parameters?.generate_audio==="boolean"?{generate_audio:true}:{}),[route.duration_parameter]:duration},inputs:[{kind:"first_frame",resource:prepared.first_frame.resource},...tracks.map((track,index)=>({kind:roles[index],resource:track.resource}))]};
}

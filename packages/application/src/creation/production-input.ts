import {z} from "zod";
import {assetPreparationPlanSchema,assetViewSchema,assetViewAngleSchema,assetCustomAngleSchema,productionIdSchema,productionRevisionRefSchema,characterBindingSchema,sceneLayoutSchema,shotPerformanceSchema,screenplaySchema,resourceRefSchema,taskIdSchema,outputSpecSchema,templateBundleRefSchema,type ScreenplayV1,type DialogueAudioBindingV1} from "@onepix/domain";
import {capabilitySelectionSchema as generationCapabilitySelectionSchema} from "../capability.js";
import {productionStyleInputSchema} from "./production-style.js";
import {productionPhasePolicySchema,defaultProductionPhasePolicy} from "./production-phase-policy.js";
import {resolveShotDialogue} from "./shot-dialogue.js";
import {validateProductionAuthoring} from "./production-authoring-validation.js";
import {deriveDialogueClock} from "./dialogue-clock.js";
import {shortDramaPresentationInputSchema} from "./drama-presentation.js";
export const productionRouteSelectionSchema=z.object({selection:generationCapabilitySelectionSchema,route_id:productionIdSchema}).strict();
export const assetPreparationPipelineInputSchema=z.object({schema_version:z.literal(1),work:productionRevisionRefSchema,plan:assetPreparationPlanSchema,width:z.number().int().min(16).max(4096),height:z.number().int().min(16).max(4096),projection:assetViewSchema.shape.projection,framing:assetViewSchema.shape.framing,image:productionRouteSelectionSchema.optional(),style:productionStyleInputSchema.omit({purpose:true,technical_view:true,generation_requested:true}).optional()}).strict();
export type ProductionRouteSelection=z.infer<typeof productionRouteSelectionSchema>;
export type AssetPreparationPipelineInputV1=z.infer<typeof assetPreparationPipelineInputSchema>;
const viewRequest=z.object({instance_id:productionIdSchema,view_id:productionIdSchema.optional(),angle:assetViewAngleSchema,custom_angle:assetCustomAngleSchema.optional(),purpose:shotPerformanceSchema.shape.views.element.shape.purpose}).strict().refine(value=>(value.angle==="custom")===Boolean(value.custom_angle),"production_custom_view_missing");
const {layout:_layout,views:_views,...performanceFields}=shotPerformanceSchema.shape;
const authoringShot=z.object({...performanceFields,audio_mode:z.enum(["native","voice_driven"]).optional(),layout_id:productionIdSchema,views:z.array(viewRequest).max(64),duration_policy:z.enum(["auto","explicit","locked"]),duration_frames:z.number().int().min(1).max(3600).optional()}).strict();
const paddingFrames=z.number().int().min(0).max(300);
const recoverySource=z.object({schema_version:z.literal(1),original_task_id:taskIdSchema}).strict();
const dialogueRecovery=recoverySource.extend({
 decisions:z.array(z.object({utterance_id:productionIdSchema,kind:z.enum(["reuse","subtitle_only","synthesize"])}).strict()).max(1024),
 padding:z.array(z.object({shot_id:productionIdSchema,lead_frames:paddingFrames,tail_frames:paddingFrames}).strict()).max(128),
});
export const productionAuthoringLayoutSchema=z.object({...sceneLayoutSchema.shape,scene:z.object({asset_id:productionIdSchema,view_id:productionIdSchema.optional(),angle:assetViewAngleSchema,custom_angle:assetCustomAngleSchema.optional()}).strict().refine(value=>(value.angle==="custom")===Boolean(value.custom_angle),"production_custom_scene_view_missing")}).strict().refine(value=>new Set(value.initial_states.map(state=>state.instance_id)).size===value.initial_states.length&&value.relations.every(relation=>value.initial_states.some(state=>state.instance_id===relation.subject)&&value.initial_states.some(state=>state.instance_id===relation.object)),"scene_layout_instance_missing");
const input=z.object({schema_version:z.literal(2),work:productionRevisionRefSchema,output:outputSpecSchema,screenplay:z.discriminatedUnion("kind",[z.object({kind:z.literal("inline"),value:screenplaySchema}).strict(),z.object({kind:z.literal("retained"),reference:resourceRefSchema}).strict()]),asset_preparation:assetPreparationPipelineInputSchema.omit({work:true}),instances:z.array(z.object({instance_id:productionIdSchema,asset_id:productionIdSchema,variant_id:productionIdSchema.optional()}).strict()).max(64),characters:z.array(characterBindingSchema).max(64),layouts:z.array(productionAuthoringLayoutSchema).min(1).max(128),shots:z.array(authoringShot).min(1).max(128),storyboard:productionRouteSelectionSchema,video:productionRouteSelectionSchema.safeExtend({audio_mode:z.enum(["native","voice_driven","hybrid"]).optional(),dialogue_route:z.enum(["native","postprocess","voiceover"]),postprocess:productionRouteSelectionSchema.optional(),silent:productionRouteSelectionSchema.optional(),fallback:productionRouteSelectionSchema.optional()}).refine(value=>value.dialogue_route!=="voiceover"||value.postprocess===undefined,"drama_voiceover_postprocess_forbidden"),lead_frames:paddingFrames,tail_frames:paddingFrames,template:templateBundleRefSchema,style:productionStyleInputSchema.omit({purpose:true,technical_view:true,generation_requested:true}).optional(),production_phase:productionPhasePolicySchema.default(defaultProductionPhasePolicy),presentation:shortDramaPresentationInputSchema.optional(),dialogue_recovery:dialogueRecovery.optional(),retained_export:recoverySource.optional()}).strict();
export type ShortDramaPipelineInputV2=z.infer<typeof input>;
/** Soundtrack ownership is independent of the lip-sync route. */
export function usesNativeAudio(input:{video?:Pick<ShortDramaPipelineInputV2["video"],"audio_mode">},shot:Pick<ShortDramaPipelineInputV2["shots"][number],"audio_mode">){
 return input.video?.audio_mode==="native"||input.video?.audio_mode==="hybrid"&&shot.audio_mode==="native";
}
export function originalUtterances(input:ShortDramaPipelineInputV2){
 return new Set(input.shots.filter(shot=>usesNativeAudio(input,shot)).flatMap(shot=>shot.dialogue_cues.map(cue=>cue.utterance_id)));
}
/** Canonical dialogue belongs to Screenplay. Every utterance is allocated exactly once. */
export function validateShortDramaScreenplay(value:ShortDramaPipelineInputV2,screenplay:ScreenplayV1){
 const lines=screenplay.scenes.flatMap(scene=>scene.utterances),used=value.shots.flatMap(shot=>shot.dialogue_cues.map(cue=>cue.utterance_id));
 if(used.length!==lines.length||new Set(used).size!==used.length||used.some((id,index)=>id!==lines[index]?.utterance_id))throw Error("drama_utterance_allocation_mismatch");
 if(screenplay.roles.some(role=>!value.characters.some(row=>row.role_id===role.role_id))||value.characters.some(character=>!screenplay.roles.some(role=>role.role_id===character.role_id)))throw Error("drama_role_identity_mismatch");
 for(const shot of value.shots)resolveShotDialogue(shot,screenplay,value.characters,usesNativeAudio(value,shot)?"original":value.video.dialogue_route);
}
export const shortDramaPipelineInputSchema=input.superRefine((value,ctx)=>{
 const fail=(message:string)=>ctx.addIssue({code:"custom",message});
 validateProductionAuthoring(value,value.asset_preparation.plan.assets,value.asset_preparation.plan.publish,(message,path)=>ctx.addIssue({code:"custom",message,path}));
 if(value.dialogue_recovery){
  if(value.retained_export)fail("drama_recovery_mode_conflict");
  const {decisions,padding}=value.dialogue_recovery;
  const cues=value.shots.filter(shot=>!usesNativeAudio(value,shot)).flatMap(shot=>shot.dialogue_cues.map(cue=>cue.utterance_id));
  if((!decisions.length&&!value.shots.some(shot=>usesNativeAudio(value,shot)))||decisions.length!==cues.length||new Set(cues).size!==cues.length||decisions.some((row,index)=>row.utterance_id!==cues[index]))fail("drama_recovery_dialogue_scope");
  const subtitles=new Set(decisions.filter(row=>row.kind==="subtitle_only").map(row=>row.utterance_id));
  if(value.shots.some(shot=>shot.dialogue_cues.some(cue=>subtitles.has(cue.utterance_id))&&
   (shot.dialogue_cues.length!==1||shot.duration_policy==="auto")))fail("drama_recovery_subtitle_scope");
  if(new Set(padding.map(row=>row.shot_id)).size!==padding.length||padding.some(row=>!value.shots.some(shot=>
   !usesNativeAudio(value,shot)&&shot.shot_id===row.shot_id&&shot.duration_policy!=="auto"&&shot.dialogue_cues.length&&
   shot.dialogue_cues.every(cue=>!subtitles.has(cue.utterance_id)))))fail("drama_recovery_padding_scope");
 }
 if(value.screenplay.kind==="inline")try{validateShortDramaScreenplay(value,value.screenplay.value);}catch(error){fail(error instanceof Error?error.message:"drama_screenplay_invalid");}
});

/** Both native preparation and storyboard projection use the exact admitted timing decisions. */
export function deriveShortDramaDialogueClock(input:ShortDramaPipelineInputV2,dialogue:readonly DialogueAudioBindingV1[]){
 const recovery=input.dialogue_recovery;
 const subtitles=new Set(recovery?.decisions.filter(row=>row.kind==="subtitle_only").map(row=>row.utterance_id));
 const padding=new Map(recovery?.padding.map(({shot_id,...values})=>[shot_id,values]));
 const shots=input.shots.map(row=>{
  const utterance_ids=row.dialogue_cues.map(cue=>cue.utterance_id),subtitle=utterance_ids.find(id=>subtitles.has(id));
  const shotPadding=padding.get(row.shot_id);
  return{...(usesNativeAudio(input,row)?{native_audio:true}:{}),shot_id:row.shot_id,duration_policy:row.duration_policy,duration_frames:row.duration_frames,utterance_ids,
   ...(shotPadding?{padding:shotPadding}:{}),...(subtitle?{subtitle_only_utterance_id:subtitle}:{})};
 });
 return deriveDialogueClock({schema_version:1,output:input.output,lead_frames:input.lead_frames,tail_frames:input.tail_frames,shots,dialogue});
}

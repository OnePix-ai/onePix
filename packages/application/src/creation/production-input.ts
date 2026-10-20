import {z} from "zod";
import {assetPreparationPlanSchema,assetViewSchema,assetViewAngleSchema,assetCustomAngleSchema,productionIdSchema,productionRevisionRefSchema,characterBindingSchema,sceneLayoutSchema,shotPerformanceSchema,screenplaySchema,resourceRefSchema,outputSpecSchema,templateBundleRefSchema,type ScreenplayV1} from "@onepix/domain";
import {capabilitySelectionSchema as generationCapabilitySelectionSchema} from "../capability.js";
import {productionStyleInputSchema} from "./production-style.js";
import {productionPhasePolicySchema,defaultProductionPhasePolicy} from "./production-phase-policy.js";
export const productionRouteSelectionSchema=z.object({selection:generationCapabilitySelectionSchema,route_id:productionIdSchema}).strict();
export const assetPreparationPipelineInputSchema=z.object({schema_version:z.literal(1),work:productionRevisionRefSchema,plan:assetPreparationPlanSchema,width:z.number().int().min(16).max(4096),height:z.number().int().min(16).max(4096),projection:assetViewSchema.shape.projection,framing:assetViewSchema.shape.framing,image:productionRouteSelectionSchema.optional(),style:productionStyleInputSchema.omit({purpose:true,technical_view:true,generation_requested:true}).optional()}).strict();
export type AssetPreparationPipelineInputV1=z.infer<typeof assetPreparationPipelineInputSchema>;
const viewRequest=z.object({instance_id:productionIdSchema,view_id:productionIdSchema.optional(),angle:assetViewAngleSchema,custom_angle:assetCustomAngleSchema.optional(),purpose:shotPerformanceSchema.shape.views.element.shape.purpose}).strict().refine(value=>(value.angle==="custom")===Boolean(value.custom_angle),"production_custom_view_missing");
const {layout:_layout,views:_views,...performanceFields}=shotPerformanceSchema.shape;
const authoringShot=z.object({...performanceFields,layout_id:productionIdSchema,views:z.array(viewRequest).max(64),duration_policy:z.enum(["auto","explicit","locked"]),duration_frames:z.number().int().min(1).max(3600).optional()}).strict();
export const productionAuthoringLayoutSchema=z.object({...sceneLayoutSchema.shape,scene:z.object({asset_id:productionIdSchema,view_id:productionIdSchema.optional(),angle:assetViewAngleSchema,custom_angle:assetCustomAngleSchema.optional()}).strict().refine(value=>(value.angle==="custom")===Boolean(value.custom_angle),"production_custom_scene_view_missing")}).strict().refine(value=>new Set(value.initial_states.map(state=>state.instance_id)).size===value.initial_states.length&&value.relations.every(relation=>value.initial_states.some(state=>state.instance_id===relation.subject)&&value.initial_states.some(state=>state.instance_id===relation.object)),"scene_layout_instance_missing");
const input=z.object({schema_version:z.literal(1),work:productionRevisionRefSchema,output:outputSpecSchema,screenplay:z.discriminatedUnion("kind",[z.object({kind:z.literal("inline"),value:screenplaySchema}).strict(),z.object({kind:z.literal("retained"),reference:resourceRefSchema}).strict()]),asset_preparation:assetPreparationPipelineInputSchema.omit({work:true}),instances:z.array(z.object({instance_id:productionIdSchema,asset_id:productionIdSchema,variant_id:productionIdSchema.optional()}).strict()).max(64),characters:z.array(characterBindingSchema).max(64),layouts:z.array(productionAuthoringLayoutSchema).min(1).max(128),shots:z.array(authoringShot).min(1).max(128),storyboard:productionRouteSelectionSchema,video:productionRouteSelectionSchema.safeExtend({dialogue_route:z.enum(["native","postprocess"]),postprocess:productionRouteSelectionSchema.optional()}),lead_frames:z.number().int().min(0).max(300),tail_frames:z.number().int().min(0).max(300),template:templateBundleRefSchema,style:productionStyleInputSchema.omit({purpose:true,technical_view:true,generation_requested:true}).optional(),production_phase:productionPhasePolicySchema.default(defaultProductionPhasePolicy)}).strict();
export type ShortDramaPipelineInputV1=z.infer<typeof input>;
/** Canonical dialogue belongs to Screenplay. Every utterance is allocated exactly once. */
export function validateShortDramaScreenplay(value:ShortDramaPipelineInputV1,screenplay:ScreenplayV1){
 const lines=screenplay.scenes.flatMap(scene=>scene.utterances),used=value.shots.flatMap(shot=>shot.utterance_ids);
 if(used.length!==lines.length||new Set(used).size!==used.length||used.some(id=>!lines.some(line=>line.utterance_id===id)))throw Error("drama_utterance_allocation_mismatch");
 for(const shot of value.shots){
  if(shot.utterance_ids.length>1)throw Error("drama_single_visible_speaker_required");
  for(const id of shot.utterance_ids){const line=lines.find(row=>row.utterance_id===id)!,character=value.characters.find(row=>row.role_id===line.role_id);if(!character?.voice||line.role_id!==shot.speaking_role_id||!shot.visible_instance_ids.includes(character.instance_id))throw Error("drama_speaker_binding_missing");}
 }
 if(screenplay.roles.some(role=>!value.characters.some(row=>row.role_id===role.role_id))||value.characters.some(character=>!screenplay.roles.some(role=>role.role_id===character.role_id)))throw Error("drama_role_identity_mismatch");
}
export const shortDramaPipelineInputSchema=input.superRefine((value,ctx)=>{
 const fail=(message:string)=>ctx.addIssue({code:"custom",message}),unique=(items:readonly string[])=>new Set(items).size===items.length,assets=value.asset_preparation.plan.assets;
 if(!unique(value.instances.map(row=>row.instance_id))||!unique(value.characters.map(row=>row.role_id))||!unique(value.layouts.map(row=>row.id))||!unique(value.shots.map(row=>row.shot_id)))fail("drama_authoring_identity_conflict");
 if(value.instances.some(instance=>!assets.some(asset=>asset.definition.asset_id===instance.asset_id))||value.characters.some(character=>!value.instances.some(instance=>instance.instance_id===character.instance_id)))fail("drama_authoring_asset_missing");
 for(const layout of value.layouts){const asset=assets.find(row=>row.definition.asset_id===layout.scene.asset_id);if(!asset||asset.definition.category!=="scene"||!asset.recipe.required_views.includes(layout.scene.angle))fail("drama_scene_asset_missing");}
 for(const shot of value.shots){
  const layout=value.layouts.find(row=>row.id===shot.layout_id);
  if(!layout||layout.axis.id!==shot.axis_id||!unique(shot.visible_instance_ids)||!unique(shot.utterance_ids)||!unique(shot.start_states.map(row=>row.instance_id))||!unique(shot.end_states.map(row=>row.instance_id))||shot.visible_instance_ids.some(id=>!value.instances.some(row=>row.instance_id===id)||!shot.start_states.some(row=>row.instance_id===id)||!shot.end_states.some(row=>row.instance_id===id)||!shot.views.some(row=>row.instance_id===id)))fail("drama_performance_incomplete");
  if(shot.duration_policy!=="auto"&&shot.duration_frames===undefined)fail("drama_explicit_duration_missing");
  for(const view of shot.views){const instance=value.instances.find(row=>row.instance_id===view.instance_id),asset=instance&&assets.find(row=>row.definition.asset_id===instance.asset_id);if(!shot.visible_instance_ids.includes(view.instance_id)||!asset?.recipe.required_views.includes(view.angle))fail("drama_requested_view_missing");}
 }
 if(value.video.dialogue_route==="postprocess"&&!value.video.postprocess)fail("drama_postprocess_route_missing");
 if(value.screenplay.kind==="inline")try{validateShortDramaScreenplay(value,value.screenplay.value);}catch(error){fail(error instanceof Error?error.message:"drama_screenplay_invalid");}
});

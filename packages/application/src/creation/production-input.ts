import {z} from "zod";
import {assetPreparationPlanSchema,assetViewSchema,assetViewAngleSchema,assetCustomAngleSchema,productionIdSchema,productionRevisionRefSchema,characterBindingSchema,sceneLayoutSchema,shotPerformanceSchema,screenplaySchema,resourceRefSchema,outputSpecSchema,templateBundleRefSchema,type ScreenplayV1} from "@onepix/domain";
import {capabilitySelectionSchema as generationCapabilitySelectionSchema} from "../capability.js";
import {productionStyleInputSchema} from "./production-style.js";
import {productionPhasePolicySchema,defaultProductionPhasePolicy} from "./production-phase-policy.js";
import {resolveShotDialogue} from "./shot-dialogue.js";
import {validateProductionAuthoring} from "./production-authoring-validation.js";
export const productionRouteSelectionSchema=z.object({selection:generationCapabilitySelectionSchema,route_id:productionIdSchema}).strict();
export const assetPreparationPipelineInputSchema=z.object({schema_version:z.literal(1),work:productionRevisionRefSchema,plan:assetPreparationPlanSchema,width:z.number().int().min(16).max(4096),height:z.number().int().min(16).max(4096),projection:assetViewSchema.shape.projection,framing:assetViewSchema.shape.framing,image:productionRouteSelectionSchema.optional(),style:productionStyleInputSchema.omit({purpose:true,technical_view:true,generation_requested:true}).optional()}).strict();
export type ProductionRouteSelection=z.infer<typeof productionRouteSelectionSchema>;
export type AssetPreparationPipelineInputV1=z.infer<typeof assetPreparationPipelineInputSchema>;
const viewRequest=z.object({instance_id:productionIdSchema,view_id:productionIdSchema.optional(),angle:assetViewAngleSchema,custom_angle:assetCustomAngleSchema.optional(),purpose:shotPerformanceSchema.shape.views.element.shape.purpose}).strict().refine(value=>(value.angle==="custom")===Boolean(value.custom_angle),"production_custom_view_missing");
const {layout:_layout,views:_views,...performanceFields}=shotPerformanceSchema.shape;
const authoringShot=z.object({...performanceFields,layout_id:productionIdSchema,views:z.array(viewRequest).max(64),duration_policy:z.enum(["auto","explicit","locked"]),duration_frames:z.number().int().min(1).max(3600).optional()}).strict();
export const productionAuthoringLayoutSchema=z.object({...sceneLayoutSchema.shape,scene:z.object({asset_id:productionIdSchema,view_id:productionIdSchema.optional(),angle:assetViewAngleSchema,custom_angle:assetCustomAngleSchema.optional()}).strict().refine(value=>(value.angle==="custom")===Boolean(value.custom_angle),"production_custom_scene_view_missing")}).strict().refine(value=>new Set(value.initial_states.map(state=>state.instance_id)).size===value.initial_states.length&&value.relations.every(relation=>value.initial_states.some(state=>state.instance_id===relation.subject)&&value.initial_states.some(state=>state.instance_id===relation.object)),"scene_layout_instance_missing");
const input=z.object({schema_version:z.literal(2),work:productionRevisionRefSchema,output:outputSpecSchema,screenplay:z.discriminatedUnion("kind",[z.object({kind:z.literal("inline"),value:screenplaySchema}).strict(),z.object({kind:z.literal("retained"),reference:resourceRefSchema}).strict()]),asset_preparation:assetPreparationPipelineInputSchema.omit({work:true}),instances:z.array(z.object({instance_id:productionIdSchema,asset_id:productionIdSchema,variant_id:productionIdSchema.optional()}).strict()).max(64),characters:z.array(characterBindingSchema).max(64),layouts:z.array(productionAuthoringLayoutSchema).min(1).max(128),shots:z.array(authoringShot).min(1).max(128),storyboard:productionRouteSelectionSchema,video:productionRouteSelectionSchema.safeExtend({dialogue_route:z.enum(["native","postprocess","voiceover"]),postprocess:productionRouteSelectionSchema.optional(),silent:productionRouteSelectionSchema.optional(),fallback:productionRouteSelectionSchema.optional()}).refine(value=>value.dialogue_route!=="voiceover"||value.postprocess===undefined,"drama_voiceover_postprocess_forbidden"),lead_frames:z.number().int().min(0).max(300),tail_frames:z.number().int().min(0).max(300),template:templateBundleRefSchema,style:productionStyleInputSchema.omit({purpose:true,technical_view:true,generation_requested:true}).optional(),production_phase:productionPhasePolicySchema.default(defaultProductionPhasePolicy)}).strict();
export type ShortDramaPipelineInputV2=z.infer<typeof input>;
/** Canonical dialogue belongs to Screenplay. Every utterance is allocated exactly once. */
export function validateShortDramaScreenplay(value:ShortDramaPipelineInputV2,screenplay:ScreenplayV1){
 const lines=screenplay.scenes.flatMap(scene=>scene.utterances),used=value.shots.flatMap(shot=>shot.dialogue_cues.map(cue=>cue.utterance_id));
 if(used.length!==lines.length||new Set(used).size!==used.length||used.some((id,index)=>id!==lines[index]?.utterance_id))throw Error("drama_utterance_allocation_mismatch");
 if(screenplay.roles.some(role=>!value.characters.some(row=>row.role_id===role.role_id))||value.characters.some(character=>!screenplay.roles.some(role=>role.role_id===character.role_id)))throw Error("drama_role_identity_mismatch");
 for(const shot of value.shots)resolveShotDialogue(shot,screenplay,value.characters,value.video.dialogue_route);
}
export const shortDramaPipelineInputSchema=input.superRefine((value,ctx)=>{
 const fail=(message:string)=>ctx.addIssue({code:"custom",message});
 validateProductionAuthoring(value,value.asset_preparation.plan.assets,value.asset_preparation.plan.publish,(message,path)=>ctx.addIssue({code:"custom",message,path}));
 if(value.screenplay.kind==="inline")try{validateShortDramaScreenplay(value,value.screenplay.value);}catch(error){fail(error instanceof Error?error.message:"drama_screenplay_invalid");}
});

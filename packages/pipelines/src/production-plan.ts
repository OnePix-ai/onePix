import {lockedNarrationShotIds} from "@onepix/domain";
import {canonicalCreationValue,productionPlanSchema,type ProductionPlan,type ProductionPhasePort,type JsonObject} from "@onepix/application";
import type {StandardContextV1} from "./standard/contracts.js";
import {assetBasedContextSchema,type AssetBasedContextV1} from "./asset-based/contracts.js";
import {requireProductionPreparation} from "./production-phase.js";
import type {resolvePipelineAuthoringPlan} from "./authoring-plan.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
export function applyProductionPlan(kind:"standard",context:StandardContextV1,raw:ProductionPlan):StandardContextV1;
export function applyProductionPlan(kind:"asset-based",context:AssetBasedContextV1,raw:ProductionPlan):AssetBasedContextV1;
export function applyProductionPlan(kind:"standard"|"asset-based",context:StandardContextV1|AssetBasedContextV1,raw:ProductionPlan):StandardContextV1|AssetBasedContextV1{
 const plan=productionPlanSchema.parse(raw),effective=plan.effective;
 if(effective.task_id!==context.task_id||effective.pipeline_id!==kind||!context.storyboard||context.storyboard.frames.length!==effective.shots.length||context.production_plan&&!same(context.production_plan,plan))throw Error("production_plan_context_mismatch");
 const common={production_plan:plan,production_source_context:context.production_source_context??context as unknown as JsonObject,title:effective.title,storyboard:{...context.storyboard,title:effective.title,frames:context.storyboard.frames.map((frame,index)=>({...frame,narration:effective.shots[index]!.text,...(effective.shots[index]!.visual_prompt!==undefined?{image_prompt:effective.shots[index]!.visual_prompt!}:{})}))}};
 if(kind==="standard")return {...context as StandardContextV1,...common,narrations:effective.shots.map(shot=>shot.text),visual_prompts:effective.shots.map(shot=>shot.visual_prompt??null)};
 const asset=context as AssetBasedContextV1,seconds=(index:number)=>effective.shots[index]!.duration_frames*effective.output.fps.denominator/effective.output.fps.numerator;
 return assetBasedContextSchema.parse({...asset,...common,script:asset.script.map((scene,index)=>({...scene,narrations:effective.shots[index]!.narration?.parts??scene.narrations,duration_seconds:seconds(index)})),scenes:asset.scenes.map((scene,index)=>({...scene,narrations:effective.shots[index]!.narration?.parts??scene.narrations,duration_seconds:seconds(index)}))});
}
export async function resolvePipelineProduction(kind:"standard",context:StandardContextV1,port:ProductionPhasePort|undefined,signal:AbortSignal):Promise<StandardContextV1>;
export async function resolvePipelineProduction(kind:"asset-based",context:AssetBasedContextV1,port:ProductionPhasePort|undefined,signal:AbortSignal):Promise<AssetBasedContextV1>;
export async function resolvePipelineProduction(kind:"standard"|"asset-based",context:StandardContextV1|AssetBasedContextV1,port:ProductionPhasePort|undefined,signal:AbortSignal){
 const prepared=requireProductionPreparation(context);if(!port?.resolveProduction)throw Error("production_plan_resolution_required");
 const plan=productionPlanSchema.parse(await port.resolveProduction({task_id:context.task_id,pipeline_id:kind,context:context as unknown as JsonObject},signal));
 if(plan.phase_id!==prepared.phase_id||plan.request_digest!==prepared.request_digest)throw Error("production_plan_original_phase_mismatch");
 return kind==="standard"?applyProductionPlan(kind,context as StandardContextV1,plan):applyProductionPlan(kind,context as AssetBasedContextV1,plan);
}
/** The same sealed clock/source projection is consumed by production and final authoring. */
export function effectiveAuthoringPlan(original:ReturnType<typeof resolvePipelineAuthoringPlan>,sealed:ProductionPlan|undefined){
 if(!sealed)return original;
 const plan=productionPlanSchema.parse(sealed);
 if(original.shots.length!==plan.effective.shots.length||!same(original.output,plan.effective.output))throw Error("production_plan_authoring_mismatch");
 return {...original,shots:original.shots.map((shot,index)=>{const current=plan.effective.shots[index]!;if(shot.id!==current.id)throw Error("production_plan_authoring_target_mismatch");const override=plan.source_overrides.find(value=>value.shot_id===shot.id);
 const projected={...shot,duration_frames:current.duration_frames,source_in_frame:current.source_in_frame??0,...(current.visual_motion?{visual_motion:current.visual_motion}:{}),...(current.source_audio?{source_audio:current.source_audio}:{})};
 if(!override)return projected;
 const selected=plan.document.artifacts.find(value=>same({id:value.id,revision:value.revision},override.artifact));
 if(!selected||selected.kind!=="image"&&selected.kind!=="video"||selected.placeholder)throw Error("production_plan_selected_source_invalid");
 const {source:_source,source_artifact:_artifact,source_work:_work,selection:_selection,video_size:_videoSize,...local}=projected;
 return {...local,visual_kind:selected.kind,source_work:override.artifact};})};
}

/** Materializers authenticate the saved original checkpoint while consuming the same sealed selection proof. */
export function productionSourceServices<T extends {readonly composition?:import("./full-pipeline-composition.js").FullPipelineCompositionPort|undefined}>(services:T,original:StandardContextV1|AssetBasedContextV1,plan:ProductionPlan):T{
 const port=services.composition;if(!port)return services;
 return {...services,composition:{
  compose:port.compose.bind(port),
  ...(port.prepare?{prepare:port.prepare.bind(port)}:{}),
  ...(port.verifyPublication?{verifyPublication:port.verifyPublication.bind(port)}:{}),
  ...(port.materialize?{materialize:(request:import("./full-pipeline-composition.js").FullPipelineMaterializeRequest,signal:AbortSignal)=>port.materialize!({...request,context:original.production_source_context??original,production_plan:plan},signal)}:{}),
 }};
}

/** Locked original audio is retained by final work derivation, never regenerated for an overlapping shot. */
export function productionNarrationEnabled(sealed:ProductionPlan|undefined,shotId:string,requested:boolean){return requested&&(!sealed||!lockedNarrationShotIds(sealed.document).includes(shotId)&&sealed.effective.shots.find(shot=>shot.id===shotId)?.narration?.parts.length!==0);}

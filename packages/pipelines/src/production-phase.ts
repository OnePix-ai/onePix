import { DefaultProductionPhaseService, productionPhasePolicySchema, productionPhaseResultSchema, type JsonObject, type ProductionPhasePort } from "@onepix/application";
import type { PipelineCheckpointV1 } from "@onepix/domain";
import { standardAuthoringPlan } from "./standard/authoring-plan.js";
import { assetBasedAuthoringPlan } from "./asset-based/authoring-plan.js";
import type { StandardContextV1 } from "./standard/contracts.js";
import type { AssetBasedContextV1 } from "./asset-based/contracts.js";

export function pipelineProductionDraft(kind:"standard"|"asset-based",context:StandardContextV1|AssetBasedContextV1){
 productionPhasePolicySchema.parse(context.input.production_phase);
 if(!context.storyboard||context.title===null)throw Error("production_phase_canonical_storyboard_required");
 const assetPlan=kind==="asset-based"?assetBasedAuthoringPlan(context as AssetBasedContextV1):undefined;
 const plan=assetPlan??standardAuthoringPlan(context as StandardContextV1);
 const input={schema_version:1 as const,task_id:context.task_id,pipeline_id:kind,context:context as unknown as JsonObject,
  title:context.title,objective:kind==="standard"?(context as StandardContextV1).input.text:(context as AssetBasedContextV1).input.intent,
  output:plan.output,narration_requested:plan.narration,
  shots:plan.shots.map((shot,index)=>({id:shot.id,text:context.storyboard!.frames[index]!.narration,...(context.storyboard!.frames[index]!.narration?{narration:{schema_version:1 as const,parts:kind==="asset-based"?[...(context as AssetBasedContextV1).scenes[index]!.narrations]:[context.storyboard!.frames[index]!.narration]}}:kind==="standard"&&!plan.narration?{narration:{schema_version:1 as const,parts:[]}}:{}),duration_frames:shot.duration_frames,
   ...(shot.visual_intent!==undefined?{visual_intent:shot.visual_intent}:{}),...(shot.visual_requirement?{visual_requirement:shot.visual_requirement}:{}),
   ...(shot.source_in_frame!==undefined?{source_in_frame:shot.source_in_frame}:{}),...(shot.visual_motion?{visual_motion:shot.visual_motion}:shot.visual_kind==="video"?{visual_motion:{kind:"native_video" as const}}:{}),...(shot.source_audio?{source_audio:shot.source_audio}:{}),
   ...(context.storyboard!.frames[index]!.image_prompt?{visual_prompt:context.storyboard!.frames[index]!.image_prompt!}:{}),
   // Animation inputs remain exact generation references in the original context;
   // the storyboard cannot claim their still image is an already selected video.
   ...(assetPlan?.strategies[index]?.kind==="animate"?{}:shot.source?{source:{kind:"task-resource" as const,ref:shot.source}}:shot.source_artifact?{source:{kind:"specialized-output" as const,artifact:shot.source_artifact}}:shot.source_work?{source:{kind:"creation-work" as const,original:shot.source_work,target:{role:"visual" as const,shot_id:shot.id}}}:{}),
  })),
 };
 return input;
}
export async function preparePipelineProduction(kind:"standard"|"asset-based",context:StandardContextV1|AssetBasedContextV1,port:ProductionPhasePort|undefined,signal:AbortSignal){
 if(!port)throw Error("production_phase_service_required");
 return new DefaultProductionPhaseService(port).prepare(pipelineProductionDraft(kind,context),signal);
}
export async function reconcilePipelineProduction(checkpoint:PipelineCheckpointV1,port:ProductionPhasePort|undefined,signal:AbortSignal){
 if(checkpoint.completed_stage!=="prepare_production")return undefined;
 if(checkpoint.next_stage!=="produce_assets"||!port)throw Error("production_phase_committed_barrier_required");
 productionPhaseResultSchema.parse(checkpoint.context.production_preparation);
 return port.reconcile(checkpoint,signal);
}
export function requireProductionPreparation(context:StandardContextV1|AssetBasedContextV1){
 return productionPhaseResultSchema.parse(context.production_preparation);
}

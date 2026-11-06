import {creationVisibleTitle} from "@onepix/domain";
import {continuityGenerationSourceSchema,validateContinuityPreparation} from "./continuity-generation.js";
import type {ProductionPlan} from "./production-plan.js";
import {creationWorkSourceSelectorSchema} from "./creation-artifact-source.js";
import { z } from "zod";
import { productionSnapshotSchema,type ProductionSnapshotV2,type ResourceRef,creationShotNarrationSchema,artifactRefSchema, creationVisualMotionSchema, creationVisualRequirementSchema, videoCreationDocumentSchema, outputSpecSchema, resourceRefSchema, sha256Schema, taskIdSchema, type VideoCreationDocumentV2, type PipelineCheckpointV1, type PipelineReviewV1 } from "@onepix/domain";
import { canonicalCreationValue } from "./contracts.js";
import { exactMediaTimingSchema, exactSourceRangeFits } from "@onepix/domain";
import { assetBasedInputSchema } from "../asset-based/contracts.js";
import { resolveAssetShotStrategy } from "./asset-shot-strategy.js";

const id=z.string().min(1).max(128);
export const productionPhaseDraftSchema=z.object({
 schema_version:z.literal(1),task_id:taskIdSchema,pipeline_id:z.enum(["standard","asset-based","short-drama"]),context:z.record(z.string(),z.json()),
 title:z.string(),objective:z.string(),output:outputSpecSchema,narration_requested:z.boolean(),
 shots:z.array(z.object({id,narration:creationShotNarrationSchema.optional(),text:z.string(),visual_intent:z.string().min(1).max(20000).optional(),visual_requirement:creationVisualRequirementSchema.optional(),duration_frames:z.number().int().positive().max(3600),visual_prompt:z.string().optional(),source_in_frame:z.number().int().nonnegative().optional(),visual_motion:creationVisualMotionSchema.optional(),source_audio:z.object({gain:z.number().min(0).max(4),locked:z.boolean()}).strict().optional(),
  source:z.union([z.object({kind:z.literal("task-resource"),ref:resourceRefSchema}).strict(),z.object({kind:z.literal("specialized-output"),artifact:artifactRefSchema}).strict(),creationWorkSourceSelectorSchema]).optional(),
 }).strict()).min(1).max(64),
}).strict().superRefine((value,ctx)=>{
 if(new Set(value.shots.map(shot=>shot.id)).size!==value.shots.length||value.shots.reduce((sum,shot)=>sum+shot.duration_frames,0)!==value.output.duration_frames)ctx.addIssue({code:"custom",message:"Canonical production draft requires unique shots and the exact authored clock"});
});
export const automaticAssetClockEvidenceSchema=z.object({schema_version:z.literal(1),sources:z.array(z.object({shot_id:id,timing:exactMediaTimingSchema.refine(value=>value.duration_ticks!==undefined&&value.time_base!==undefined,"Measured video duration is required")}).strict()).min(1).max(64)}).strict();
export type AutomaticAssetClockEvidence=z.infer<typeof automaticAssetClockEvidenceSchema>;
/** Only an unassigned Asset clock can adapt to measured native video coverage. */
export function allocateAutomaticAssetClock(raw:ProductionPhaseDraft,rawEvidence:AutomaticAssetClockEvidence["sources"]):ProductionPhaseDraft["shots"]|undefined {
 const input=productionPhaseDraftSchema.parse(raw);
 if(input.pipeline_id!=="asset-based"||input.context.production_plan||input.shots.some(shot=>shot.source_audio))return undefined;
 const asset=assetBasedInputSchema.parse(input.context.input),authoring=asset.authoring;
 if(authoring?.output||authoring?.shots?.some(shot=>shot.duration_frames!==undefined))return undefined;
 const selected=input.shots.map((shot,index)=>{
  const ref=shot.source?.kind==="task-resource"?shot.source.ref:undefined;
  const source=ref?asset.assets.find(row=>canonicalCreationValue(row.resource)===canonicalCreationValue(ref)):undefined;
  if(!source)throw Error("automatic_asset_clock_original_source_required");
  return resolveAssetShotStrategy(source,authoring?.shots?.[index],asset.animation).kind;
 });
 const videos=input.shots.filter((_,index)=>selected[index]==="native_video");
 if(videos.length===0)return undefined;
 const measured=automaticAssetClockEvidenceSchema.safeParse({schema_version:1,sources:rawEvidence});
 if(!measured.success)throw Error("automatic_asset_clock_evidence_invalid");
 const evidence=measured.data.sources;
 if(evidence.length!==videos.length||new Set(evidence.map(row=>row.shot_id)).size!==evidence.length||evidence.some(row=>!videos.some(shot=>shot.id===row.shot_id)))throw Error("automatic_asset_clock_evidence_mismatch");
 let remainder=0;
 const shots=input.shots.map((shot,index)=>{
  if(selected[index]!=="native_video")return {...shot};
  const timing=evidence.find(row=>row.shot_id===shot.id)!.timing;
  let low=0,high=shot.duration_frames;
  while(low<high){const duration_frames=Math.ceil((low+high)/2);if(exactSourceRangeFits(timing,{source_in_frame:shot.source_in_frame??0,duration_frames,fps:input.output.fps}))low=duration_frames;else high=duration_frames-1;}
  if(low===0)throw Error("automatic_asset_clock_source_range_unavailable");
  remainder+=shot.duration_frames-low;return {...shot,duration_frames:low};
 });
 for(const [index,shot] of shots.entries())if(selected[index]==="still"){
  const added=Math.min(remainder,3600-shot.duration_frames);shot.duration_frames+=added;remainder-=added;
 }
 if(remainder!==0)throw Error("automatic_asset_clock_source_range_unavailable");
 return productionPhaseDraftSchema.parse({...input,shots}).shots;
}
const common={clock_evidence:automaticAssetClockEvidenceSchema.optional(),continuity_sources:z.array(continuityGenerationSourceSchema).max(1088).optional(),schema_version:z.literal(1),phase_id:id,request_digest:sha256Schema,draft:videoCreationDocumentSchema,draft_ref:resourceRefSchema,assessment_ref:resourceRefSchema,missing_audio:z.string().min(1).optional()};
export const productionPhaseResultSchema=z.discriminatedUnion("status",[
 z.object({...common,status:z.literal("ready"),proxy:artifactRefSchema.refine(ref=>ref.kind==="video"),receipt_ref:resourceRefSchema,owner_id:id}).strict(),
 z.object({...common,status:z.literal("unavailable"),reason:z.string().min(1).max(4096)}).strict(),
]);
export type ProductionPhaseDraft=z.infer<typeof productionPhaseDraftSchema>;
export type ProductionPhaseResult=z.infer<typeof productionPhaseResultSchema>;
export interface ProductionPhasePort {
 prepareDrama?(operationId:string,signal:AbortSignal):Promise<{snapshot:ProductionSnapshotV2;reference:ResourceRef}>;
 resolveProduction?(input:{task_id:string;pipeline_id:"standard"|"asset-based"|"short-drama";context:ProductionPhaseDraft["context"]},signal:AbortSignal):Promise<ProductionPlan>;
 prepare(input:ProductionPhaseDraft,signal:AbortSignal):Promise<ProductionPhaseResult>;
 reconcile(checkpoint:PipelineCheckpointV1,signal:AbortSignal):Promise<PipelineReviewV1|undefined>;
}
/** Shared coordinator: hosts authenticate sources/effects; canonical authoring remains one clock. */
export class DefaultProductionPhaseService implements ProductionPhasePort {
 readonly host:ProductionPhasePort;
 constructor(host:ProductionPhasePort){this.host=host;}
 async prepareDrama(operationId:string,signal:AbortSignal){signal.throwIfAborted();if(!this.host.prepareDrama)throw Error("production_phase_drama_host_unavailable");const result=await this.host.prepareDrama(operationId,signal);signal.throwIfAborted();return{snapshot:productionSnapshotSchema.parse(result.snapshot),reference:resourceRefSchema.parse(result.reference)};}
 async prepare(raw:ProductionPhaseDraft,signal:AbortSignal):Promise<ProductionPhaseResult>{
  signal.throwIfAborted();const input=productionPhaseDraftSchema.parse(raw);
  const result=productionPhaseResultSchema.parse(await this.host.prepare(input,signal));signal.throwIfAborted();
  const expectedShots=result.clock_evidence?allocateAutomaticAssetClock(input,result.clock_evidence.sources):input.shots;
  if(!expectedShots)throw Error("production_phase_automatic_asset_clock_not_admitted");
  const draft=result.draft;
  if(input.pipeline_id!=="short-drama")validateContinuityPreparation(draft,result.continuity_sources,input.task_id);
  else if(result.continuity_sources?.length)throw Error("production_phase_drama_original_continuity_owner_required");
  let start=0;
  const mismatch=draft.brief.title!==input.title||draft.brief.objective!==input.objective||canonicalCreationValue(draft.brief.output)!==canonicalCreationValue(input.output)||draft.shots.length!==input.shots.length||draft.timeline.clips.length!==input.shots.length||expectedShots.some((shot,index)=>{
   const actual=draft.shots[index],clip=draft.timeline.clips[index],expectedStart=start;start+=shot.duration_frames;
   return !actual||actual.id!==shot.id||actual.intent!==(shot.visual_intent??shot.text)||actual.duration_frames!==shot.duration_frames||!clip||clip.shot_id!==shot.id||clip.start_frame!==expectedStart||clip.duration_frames!==shot.duration_frames;
  });
  if(mismatch)throw Error("production_phase_canonical_draft_mismatch");
  for(const [index,shot] of input.shots.entries()){
   if(!shot.source)continue;
   const actual=draft.shots[index]!,clip=draft.timeline.clips[index]!;
   if(clip.source_in_frame!==(shot.source_in_frame??0)||shot.visual_motion&&canonicalCreationValue(actual.visual_motion)!==canonicalCreationValue(shot.visual_motion))throw Error("production_phase_canonical_source_mismatch");
   if(shot.source_audio){const track=draft.audio_tracks.find(track=>track.id===`source_${shot.id}`),audio=track?.clips[0];if(!track||track.role!=="source"||track.locked!==shot.source_audio.locked||track.clips.length!==1||!audio||audio.gain!==shot.source_audio.gain||audio.start_frame!==clip.start_frame||audio.duration_frames!==clip.duration_frames||audio.source_in_frame!==clip.source_in_frame||canonicalCreationValue(audio.artifact)!==canonicalCreationValue(clip.artifact))throw Error("production_phase_canonical_source_audio_mismatch");}
  }
  if([result.draft_ref,result.assessment_ref,...(result.status==="ready"?[result.proxy,result.receipt_ref]:[])].some(ref=>ref.task_id!==input.task_id))throw Error("production_phase_task_identity_mismatch");
  if(input.narration_requested&&!draft.audio_tracks.some(track=>track.role==="narration")&&!result.missing_audio)throw Error("production_phase_missing_audio_must_be_explicit");
  return result;
 }
 reconcile(checkpoint:PipelineCheckpointV1,signal:AbortSignal){signal.throwIfAborted();return this.host.reconcile(checkpoint,signal);}
}

/** Seal the original authored cue identities, including empty dialogue cues. */
export function productionPhaseTargets(document:VideoCreationDocumentV2){
 return [{kind:"work" as const,id:document.id},...document.shots.map(shot=>({kind:"shot" as const,id:shot.id})),...document.timeline.clips.map(clip=>({kind:"clip" as const,id:clip.id})),...document.shots.flatMap(shot=>[
 ...(creationVisibleTitle(shot)?[{kind:"cue" as const,id:`title:${shot.id}`}]:[]),
 ...(shot.caption?[{kind:"cue" as const,id:`caption:${shot.id}`}]:[]),
 ...(shot.dialogue_captions?.cues.map(cue=>({kind:"cue" as const,id:`dialogue:${cue.utterance_id}`}))??[]),
 ]),...document.audio_tracks.map(track=>({kind:"track" as const,id:track.id}))];
}

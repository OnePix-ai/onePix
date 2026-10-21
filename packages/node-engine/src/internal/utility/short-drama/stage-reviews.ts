import {z} from "zod";
import {canAdvanceCreationStage,pipelineCheckpointSchema,resourceRefSchema,screenplaySchema,type PipelineCheckpointV1,type PipelineReviewV1,type TaskSessionId} from "@onepix/domain";
import {CreationPipelineStageReviewService,canonicalCreationValue,creationPipelineStageReviewSchema,type ArtifactStore,type CreationStateV2} from "@onepix/application";
import {assetPreparationContextSchema,shortDramaContextSchema} from "@onepix/pipelines";
import type {TaskResourceStore} from "@onepix/persistence";
import type {DesktopCreationEntry} from "../task-session/creation-entry.js";
import type {DesktopCompositionHost} from "../composition/host.js";
import type {StandardArtifactManifestRegistry} from "../standard/media-service.js";
import {NativeProductionFiles,productionDigest} from "./files.js";
import {NativeProductionStageStore} from "./records.js";
import {NativeAssetViewNodeStore} from "../assets/preparation-owner.js";
import type {NativeDramaEvidenceReaders} from "./evidence-readers.js";
interface Options {entry():DesktopCreationEntry;artifacts:ArtifactStore;resources:TaskResourceStore;manifest:StandardArtifactManifestRegistry;composition():Pick<DesktopCompositionHost,"sourceAuthority"|"fullPipeline">;drama:Pick<NativeDramaEvidenceReaders,"final">;}
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b),shortStages={setup_environment:"brief",resolve_screenplay:"script",produce_assets:"assets",post_production:"rough_cut",finalize:"final"} as const,assetStages={setup_environment:"brief",prepare_assets:"storyboard",finalize:"final"} as const;
/** Current original checkpoint reviews; no new operation, generation, rendering or spending owner. */
export class NativeProducerStageReviews {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 async reconcile(raw:PipelineCheckpointV1,signal:AbortSignal):Promise<PipelineReviewV1|undefined>{
  const options=this.options,checkpoint=pipelineCheckpointSchema.parse(raw),pipeline=checkpoint.pipeline_id;if(!["asset-preparation","short-drama"].includes(pipeline)||!checkpoint.completed_stage||!checkpoint.next_stage&&checkpoint.completed_stage!=="finalize")return undefined;
  const stages:Partial<Record<import("@onepix/domain").PipelineStage,import("@onepix/domain").CreationStage>>=pipeline==="short-drama"?shortStages:assetStages,stage=stages[checkpoint.completed_stage];if(!stage)return undefined;
  const entry=options.entry(),admission=await entry.originalAdmission(checkpoint.task_id);if(!admission||"kind"in admission.request||admission.request.pipeline_id!==pipeline||admission.input_digest!==checkpoint.request_sha256||!same(admission.request,checkpoint.original_request)||!same(checkpoint.context.input,admission.request.input))throw Error("production_stage_original_checkpoint");
  const current=async(active:AbortSignal)=>{const original=await options.composition().sourceAuthority.resolveProducerOwner(admission.operation_id,active),saved=await options.composition().fullPipeline.options.checkpoints.load(admission.task_id);if(!same(original.parent,admission)||!same(saved,checkpoint)||!["running","awaiting_review"].includes(original.run.status))throw Error("production_stage_original_checkpoint");};await current(signal);
  const state=await entry.sessions.get(admission.task_session_id);if(!state||state.document.id!==admission.document.id)throw Error("production_stage_original_work");if(canAdvanceCreationStage(state.session.execution_policy,stage,state.document.revision))return undefined;
  const files=new NativeProductionFiles({...options,task_id:admission.task_id,admit:async()=>{throw Error("production_stage_review_readonly");}}),resources:ReturnType<typeof resourceRefSchema.parse>[]=[],artifacts:import("@onepix/domain").ArtifactRef[]=[];let summary=state.document.brief.objective;
  if(stage==="final"){
   if(pipeline==="short-drama"){const context=shortDramaContextSchema.parse(checkpoint.context);if(!context.output||!entry.dependencies.production?.verifyDrama)throw Error("production_stage_original_final_missing");await entry.dependencies.production.verifyDrama(admission,context.output,signal);artifacts.push(context.output.final_video);resources.push(context.output.publication,context.output.assessment);}else{const context=assetPreparationContextSchema.parse(checkpoint.context);if(!context.output||!entry.dependencies.production?.verifyAsset)throw Error("production_stage_original_final_missing");await entry.dependencies.production.verifyAsset(admission,context.output,signal);artifacts.push(...context.output.previews);resources.push(context.output.manifest);}summary="Original final delivery; technical, perceptual and human assessment remain separate.";
  }else if(pipeline==="short-drama"){
   const context=shortDramaContextSchema.parse(checkpoint.context),retained=new NativeProductionStageStore({...options,admission,originalAdmission:task=>entry.originalAdmission(task)});
   if(stage==="script"){
    const saved=z.object({reference:resourceRefSchema}).passthrough().parse(await retained.read("screenplay",signal));if(!same(saved.reference,context.screenplay))throw Error("production_stage_original_screenplay");const screenplay=screenplaySchema.parse(await files.readJson(saved.reference,signal));resources.push(saved.reference);summary=screenplay.scenes.flatMap(scene=>scene.utterances.map(line=>`${line.role_id}: ${line.text}`)).join("\n").slice(0,30000);
   }else if(stage==="assets"){
    if(!context.production_work)throw Error("production_stage_original_clips");const document=importedVideoDocument(await files.readJson(context.production_work,signal)),value=await options.drama.final.read(checkpoint,document,signal);resources.push(context.production_work);artifacts.push(...value.inventory.filter(row=>row.operation==="visual"&&row.artifact.kind==="video").map(row=>row.artifact));summary="Generated clips are ready. Final playback uses canonical dialogue and discards provider audio.";
   }else if(stage==="rough_cut"){
    if(!context.composition||!context.production_work)throw Error("production_stage_original_composition");if(!same(await retained.read("composition",signal),context.composition))throw Error("production_stage_original_composition");const publication=z.object({artifact:z.unknown()}).passthrough().parse(await files.readJson(context.composition,signal)),document=importedVideoDocument(await files.readJson(context.production_work,signal));await options.composition().fullPipeline.verifyPublication({task_id:admission.task_id,pipeline_id:"short-drama",document,publication:publication as never},signal);resources.push(context.composition);artifacts.push(importedArtifact(publication.artifact));summary="The original composed film is ready for stage review; visual and human assessment remain separate.";
   }
  }else if(stage==="storyboard"){
   const context=assetPreparationContextSchema.parse(checkpoint.context);if(!context.packages)throw Error("production_stage_original_asset_packages");const nodes=new NativeAssetViewNodeStore({task_id:admission.task_id,artifacts:options.artifacts,admitRetention:async()=>{throw Error("production_stage_review_readonly");}});
   for(const pkg of context.packages){resources.push(pkg.definition);for(const view of pkg.view_set.views){if(!same(await nodes.readNode(view.id,signal),view))throw Error("production_stage_original_view");await files.readArtifact(view.media,signal);await files.readJson(view.origin.evidence,signal);artifacts.push(view.media);}}summary=context.packages.map(pkg=>`${pkg.asset_id}: ${pkg.view_set.views.map(view=>view.angle).join(" / ")}`).join("\n").slice(0,30000);
  }
  const proof=creationPipelineStageReviewSchema.parse({schema_version:1,pipeline_id:pipeline,operation_id:admission.operation_id,task_id:admission.task_id,phase_id:`producer_${productionDigest([admission.identity_digest,checkpoint,stage]).slice(0,48)}`,stage,request_digest:admission.input_digest,checkpoint_digest:productionDigest(checkpoint),work:{id:state.document.id,revision:state.document.revision,digest:productionDigest(state.document)},resources,artifacts:artifacts.slice(0,256),summary});
  return new CreationPipelineStageReviewService({sessions:entry.sessions.store,clock:entry.dependencies.clock,digest:productionDigest,authority:{verify:async(value,actual,active)=>{await current(active);if(!same(value,proof)||actual.session.task_session_id!==admission.task_session_id||actual.document.id!==proof.work.id||actual.document.revision!==proof.work.revision||productionDigest(actual.document)!==proof.work.digest)throw Error("production_stage_original_work");}}}).publish({task_session_id:admission.task_session_id,expected_revision:state.revision,proof},signal);
 }
 async verifyResume(id:TaskSessionId,expected:CreationStateV2,signal:AbortSignal){
  const state=await this.options.entry().sessions.get(id),proof=state?.pipeline_stage_review;if(!state||!proof||!same(state,expected)||state.session.pending_review)throw Error("production_stage_confirmation_required");const checkpoint=await this.options.composition().fullPipeline.options.checkpoints.load(proof.task_id);if(!checkpoint||productionDigest(checkpoint)!==proof.checkpoint_digest||await this.reconcile(checkpoint,signal))throw Error("production_stage_confirmation_required");if(!same(await this.options.entry().sessions.get(id),state))throw Error("production_stage_current_state_changed");
 }
}
import {artifactRefSchema,videoCreationDocumentSchema} from "@onepix/domain";
const importedArtifact=(value:unknown)=>artifactRefSchema.parse(value),importedVideoDocument=(value:unknown)=>videoCreationDocumentSchema.parse(value);

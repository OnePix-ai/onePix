import {taskOwnershipScope} from "@onepix/domain";
import {dramaStoryboardCompositionOwner} from "../short-drama/phase-owner.js";
import { assertCreationContinuityGraph, requireVideoCreationDocument } from "@onepix/domain";
import {prepareRetainedAudioSources} from "./retained-audio-sources.js";
import {allocateAutomaticAssetClock,continuitySourceSelectors,validateContinuityPreparation,type AutomaticAssetClockEvidence,type ContinuityGenerationSource} from "@onepix/application";
import { realpath,lstat } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { canonicalCreationValue, applyResolvedStylePlan, deriveProductionDocument, productionPhaseTargets, productionPhaseDraftSchema, productionPhasePolicySchema, productionPhaseResultSchema, productionPhaseTargetSealSchema, pipelineRunCompositionIdentitySchema, pipelineRunCompositionRecordSchema, type ProductionPlan, type ProductionPhaseDraft, type ProductionPhaseResult, type ProductionPhasePort, type PipelineRunCompositionRecord } from "@onepix/application";
import { artifactRefSchema, historyJsonValueSchema, pipelineRequestSchema, type ArtifactRef, type ArtifactRecord, type PipelineCheckpointV1, type PipelineReviewV1 } from "@onepix/domain";
import { buildAuthoredWork, pipelineProductionDraft, standardContextSchema, assetBasedContextSchema,standardProviderSnapshotTraceSchema } from "@onepix/pipelines";
import { videoCoverage,compositionSourceEvidenceSchema } from "@onepix/media";
import { createStoryboardSource,FfmpegMediaExecutor } from "@onepix/media/node";
import { FilePipelineRunCompositionStore } from "@onepix/persistence";
import { compositionDigest,verifiedCompositionBytes } from "../media/creation-composition-authority.js";
import { DesktopPipelineSourceOwner } from "./pipeline-source-owner.js";
import type { DesktopPipelineRunCompositionPort,DesktopPipelineRunCompositionPortOptions } from "./full-pipeline-port.js";

const same=(left:unknown,right:unknown)=>canonicalCreationValue(left)===canonicalCreationValue(right);
const byteDigest=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
function measuredClockSources(shots:ProductionPhaseDraft["shots"],visuals:ArtifactRef[],sources:PipelineRunCompositionRecord["sources"]):AutomaticAssetClockEvidence["sources"] {
 return visuals.flatMap((artifact,index)=>{
  if(artifact.kind!=="video")return [];
  const source=sources.find(row=>same(row.artifact,artifact));
  if(!source)throw Error("production_phase_clock_original_probe_missing");
  return [{shot_id:shots[index]!.id,timing:{schema_version:1 as const,stream_index:0,...videoCoverage({artifact,original:source.original,evidence:compositionSourceEvidenceSchema.parse(source.evidence)})}}];
 });
}
export interface DesktopProductionPhaseOptions extends DesktopPipelineRunCompositionPortOptions {
 readonly drama?:Pick<import("../short-drama/storyboard-owner.js").DramaStoryboardBarrierOwner,"seal">;
 readonly composition:DesktopPipelineRunCompositionPort;
 readonly resolveProduction?: (checkpoint:PipelineCheckpointV1,result:ProductionPhaseResult,signal:AbortSignal)=>Promise<ProductionPlan>;
 readonly review?: (checkpoint:PipelineCheckpointV1,result:ProductionPhaseResult,signal:AbortSignal)=>Promise<PipelineReviewV1|undefined>;
}
/** Original-run preparation owner. Re-entry reads immutable sources and finite composition journals. */
export class DesktopProductionPhaseService implements ProductionPhasePort {
 constructor(readonly options:DesktopProductionPhaseOptions){}
 async prepareDrama(operationId:string,signal:AbortSignal){signal.throwIfAborted();if(!this.options.drama)throw Error("production_phase_drama_host_unavailable");return this.options.drama.seal(operationId,signal); }
 async resolveProduction(input:Parameters<NonNullable<ProductionPhasePort["resolveProduction"]>>[0],signal:AbortSignal):Promise<ProductionPlan>{
  signal.throwIfAborted();const checkpoint=await this.options.checkpoints.load(input.task_id);
  if(!checkpoint?.original_request||checkpoint.completed_stage!=="prepare_production"||checkpoint.next_stage!=="produce_assets"||checkpoint.pipeline_id!==input.pipeline_id||!same(checkpoint.context,input.context)||compositionDigest(checkpoint.original_request)!==checkpoint.request_sha256)throw Error("production_plan_exact_checkpoint_required");
  if(!this.options.resolveProduction)throw Error("production_plan_host_resolution_required");
  const prepared=productionPhaseResultSchema.parse(checkpoint.context.production_preparation),plan=await this.options.resolveProduction(checkpoint,prepared,signal);
  if (input.pipeline_id === "short-drama") {
   if (prepared.continuity_sources?.length) throw Error("production_phase_drama_original_continuity_owner_required");
   return plan;
  }
  const proofs=validateContinuityPreparation(plan.document,prepared.continuity_sources,input.task_id),sources=new DesktopPipelineSourceOwner(this.options);
  for(const proof of proofs)await sources.verifyGenerationSource(proof,{task_id:input.task_id,pipeline_id:input.pipeline_id,request_digest:checkpoint.request_sha256},signal);
  return plan;
 }
 async prepare(raw:ProductionPhaseDraft,signal:AbortSignal):Promise<ProductionPhaseResult>{
  signal.throwIfAborted();
  const checkpoint=await this.options.checkpoints.load(raw.task_id);
  if(!checkpoint?.original_request||checkpoint.completed_stage!==(checkpoint.pipeline_id==="short-drama"?"plan_storyboards":"initialize_storyboard")||checkpoint.next_stage!=="prepare_production"||!same(checkpoint.context,raw.context))throw Error("production_phase_exact_checkpoint_required");
  const input=productionPhaseDraftSchema.parse(raw),request=pipelineRequestSchema.parse(checkpoint.original_request);
  const pipeline_id=input.pipeline_id;if(pipeline_id==="short-drama"&&!this.options.dramaPreparation)throw Error("production_phase_drama_host_required");
  if(checkpoint.request_sha256!==compositionDigest(request)||request.pipeline_id!==pipeline_id||!same(request.input,checkpoint.context.input))throw Error("production_phase_original_request_mismatch");
  const drama=pipeline_id==="short-drama"?await this.options.dramaPreparation!.read(checkpoint,signal):undefined,context=pipeline_id==="standard"?standardContextSchema.parse(checkpoint.context):pipeline_id==="asset-based"?assetBasedContextSchema.parse(checkpoint.context):undefined;
  const canonical=drama?.draft??(context&&pipeline_id!=="short-drama"?pipelineProductionDraft(pipeline_id,context):undefined);if(!canonical||!same(input,canonical))throw Error("production_phase_canonical_input_mismatch");
  const policy=productionPhasePolicySchema.parse(request.input.production_phase);
  const run=await this.options.tasks.loadRun(input.task_id);
  if(!run||run.status!=="running"||!run.origin||run.pipeline_id!==pipeline_id)throw Error("production_phase_original_run_missing");
  const identity=pipelineRunCompositionIdentitySchema.parse({task_id:run.task_id,created_at:run.created_at,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,provider_invocation_scope:run.provider_invocation_scope,origin:run.origin});
  const path=join(await realpath(this.options.tasksRoot),run.task_id),[resolved,stat,workspace]=await Promise.all([realpath(path),lstat(path),this.options.workspaces.load(run.task_id)]);
  if(!workspace||resolved!==path||!stat.isDirectory()||stat.isSymbolicLink())throw Error("production_phase_original_workspace_missing");
  const workspace_root_digest=compositionDigest({path:resolved,dev:stat.dev,ino:stat.ino});
  const original=run.origin.kind==="creation"?await this.options.creationAuthority?.resolveProducerOwner(run.origin.operation_id,signal):undefined;
  if(run.origin.kind==="creation"&&(!original||original.parent.task_id!==run.task_id||original.parent.task_session_id!==run.origin.task_session_id||!same(original.parent.request,request)))throw Error("production_phase_original_admission_mismatch");
  if(original)assertCreationContinuityGraph(original.parent.document,input.shots.map(shot=>shot.id));
  const trace=standardProviderSnapshotTraceSchema.parse(checkpoint.context.provider_snapshot);if(!trace)throw Error("production_phase_original_provider_missing");
  const id=`pipeline_${compositionDigest(identity)}_storyboard`,phase_id=`phase_${compositionDigest([identity,checkpoint.request_sha256,compositionDigest(checkpoint)]).slice(0,40)}`;
  const store=new FilePipelineRunCompositionStore(this.options.root);
  let owner=await store.get(id);
  if(owner){
   if(owner.phase.kind!=="storyboard"||owner.phase.phase_id!==phase_id||!same(owner.checkpoint,checkpoint)||!same(owner.run,identity)||owner.workspace_root_digest!==workspace_root_digest)throw Error("production_phase_original_owner_mismatch");
  }else if(drama){
   if(!original)throw Error("production_phase_drama_original_admission_required");owner=dramaStoryboardCompositionOwner({id,phase_id,identity,request,checkpoint,workspace,workspace_root_digest,trace,admission:original.parent,policy,prepared:drama});await store.admit(owner);
  }else{
   if(!context||pipeline_id==="short-drama")throw Error("production_phase_drama_host_required");
   const facts:import("@onepix/pipelines").AuthoredSourceFact[]=[],sources:PipelineRunCompositionRecord["sources"]=[],maps:Extract<PipelineRunCompositionRecord["phase"],{kind:"storyboard"}>["source_map"]=[];
   const logicalCopies=new Map<string,import("@onepix/domain").CreationArtifactRevisionRef>();
   const frames:import("@onepix/pipelines").AuthoredWorkFacts["frames"][number][]=[];
   const materializer=new DesktopPipelineSourceOwner(this.options);
   for(const [index,shot] of input.shots.entries()){
    signal.throwIfAborted();let artifact:ArtifactRef,record:ArtifactRecord|undefined,sourceReceipt:import("@onepix/domain").ResourceRef|undefined;
    if(shot.source){
     let kind:"image"|"video";
     if(shot.source.kind==="specialized-output")kind="video";
     else if(shot.source.kind==="creation-work"){
      const selected=shot.source.original,source=original?.parent.document.artifacts.find(value=>value.id===selected.id&&value.revision===selected.revision);
      if(!source||source.kind!=="image"&&source.kind!=="video")throw Error("production_phase_original_visual_missing");kind=source.kind;
     }
     else{const value=await this.options.resources.resolve(shot.source.ref,signal);if(!value.mediaType.startsWith("image/")&&!value.mediaType.startsWith("video/"))throw Error("production_phase_visual_source_invalid");kind=value.mediaType.startsWith("image/")?"image":"video";}
     const materialized=await materializer.materialize({task_id:run.task_id,pipeline_id:pipeline_id,context:checkpoint.context,phase:"storyboard",kind,source:shot.source},signal);
     sourceReceipt=materialized.source_receipt;
     artifact=materialized.artifact;if(shot.source.kind==="creation-work")logicalCopies.set(canonicalCreationValue(artifact),shot.source.original);record=(await this.options.artifacts.list(run.task_id)).find(row=>row.path===materialized.path&&row.sha256===artifact.digest);
     if(!record)throw Error("production_phase_materialized_record_missing");
    }else{
     const bytes=createStoryboardSource(input.output.width,input.output.height),digest=byteDigest(bytes);
     artifact=artifactRefSchema.parse({schema_version:1,id:`art_${compositionDigest([phase_id,"labelled-storyboard-plane",digest]).slice(0,26)}`,task_id:run.task_id,kind:"image",digest});
     const artifactPath=`assets/${artifact.id}.png` as const;
     record=(await this.options.artifacts.list(run.task_id)).find(row=>row.path===artifactPath);
     if(!record)record=await this.options.artifacts.put({task_id:run.task_id,kind:"image",path:artifactPath,bytes});
    }
    await verifiedCompositionBytes(this.options.artifacts,artifact,record,signal);
    const fact={artifact};facts.push(fact);frames.push({index,narration:shot.text,visual:fact,graphicCaption:true});
    const existingSource=sources.find(source=>same(source.artifact,artifact));
    if(existingSource){
     if(sourceReceipt&&!existingSource.materializations?.some(ref=>same(ref,sourceReceipt)))existingSource.materializations=[...(existingSource.materializations??[]),sourceReceipt];
    }else{
     const executor=new FfmpegMediaExecutor({artifactStore:this.options.artifacts,runtime:this.options.runtime,utilityRoot:this.options.utilityRoot,inputBytes:{resolve:async ref=>same(ref,artifact)?verifiedCompositionBytes(this.options.artifacts,artifact,record,signal):undefined}});
     const probe=await executor.execute({kind:"probe",operation:"collect_stable_probe",inspection:"composition",media:artifact},{taskId:run.task_id,correlationId:`correlation_${compositionDigest([phase_id,artifact.id,"probe"]).slice(0,26)}`,signal});
     if(probe.kind!=="composition-source")throw Error("production_phase_source_probe_missing");
     sources.push({artifact,record,original:{id:`visual_${index}`,revision:0,digest:artifact.digest},evidence:historyJsonValueSchema.parse(compositionSourceEvidenceSchema.parse(probe.evidence)),...(sourceReceipt?{materializations:[sourceReceipt]}:{})});
    }
   }
   const canAllocate=pipeline_id==="asset-based"&&(!original||original.parent.source.kind!=="approved_plan"&&requireVideoCreationDocument(original.parent.document).shots.length===0&&requireVideoCreationDocument(original.parent.document).audio_tracks.length===0);
   const preparedShots=canAllocate?allocateAutomaticAssetClock(input,measuredClockSources(input.shots,frames.map(frame=>frame.visual.artifact),sources))??input.shots:input.shots;
   const plan={output:input.output,narration:false,shots:preparedShots.map((shot,index)=>({id:shot.id,duration_frames:shot.duration_frames,visual_kind:frames[index]!.visual.artifact.kind as "image"|"video",source_in_frame:shot.source?shot.source_in_frame??0:0,...(shot.source_audio&&frames[index]!.visual.artifact.kind==="video"?{source_audio:shot.source_audio}:{}),visual_motion:shot.source&&shot.visual_motion?shot.visual_motion:{kind:frames[index]!.visual.artifact.kind==="video"?"native_video" as const:"still" as const}}))};
   let draft=applyResolvedStylePlan(buildAuthoredWork({taskId:run.task_id,title:input.title,objective:input.objective,plan,frames,sources:facts,recipes:context.prepared_recipes,style:context.prepared_style??context.input.authoring?.style,bgm:{mode:"none",music:null,volume:0},inventory:[]}),context.resolved_style_plan);

   for(const [index,shot] of draft.shots.entries()){
    if(input.shots[index]!.narration)shot.narration=input.shots[index]!.narration;
    if(input.shots[index]!.visual_intent)shot.intent=input.shots[index]!.visual_intent!;
    const placeholder=!input.shots[index]!.source,artifact=draft.artifacts.find(artifact=>artifact.id===shot.selected_visual?.id&&artifact.revision===shot.selected_visual.revision)!;
    if(placeholder&&artifact.kind==="image"){artifact.placeholder={schema_version:1,kind:"storyboard",phase_id};}

   }
   if(original){
    const copies=draft.artifacts.flatMap(artifact=>{const ref=artifact.kind!=="text"?logicalCopies.get(canonicalCreationValue(artifact.content)):undefined;return ref?[{generated:{id:artifact.id,revision:artifact.revision},original:ref}]:[];});
    draft=deriveProductionDocument(requireVideoCreationDocument(original.parent.document),draft,phase_id,copies,undefined,context.resolved_style_plan);
   }
   for(const [index,shot] of draft.shots.entries())maps.push({shot_id:shot.id,source:shot.selected_visual!,treatment:input.shots[index]!.source?"selected-source":"labelled-placeholder"});
   for(const source of sources){const originalRef=logicalCopies.get(canonicalCreationValue(source.artifact));const authored=draft.artifacts.find(artifact=>originalRef?artifact.id===originalRef.id&&artifact.revision===originalRef.revision:artifact.kind!=="text"&&same(artifact.content,source.artifact));if(!authored)throw Error("production_phase_source_map_missing");source.original={id:authored.id,revision:authored.revision,digest:authored.digest};}
   if(original){
    const retained=await prepareRetainedAudioSources(draft,requireVideoCreationDocument(original.parent.document),sources,async selection=>{
     const source=draft.artifacts.find(row=>row.id===selection.original.id&&row.revision===selection.original.revision);
     if(!source||source.kind!=="audio"&&source.kind!=="video")throw Error("production_phase_retained_audio_missing");
     const copied=await materializer.materialize({task_id:run.task_id,pipeline_id:pipeline_id,context:checkpoint.context,phase:"storyboard",kind:source.kind,source:selection},signal);
     const record=(await this.options.artifacts.list(run.task_id)).find(row=>row.path===copied.path&&row.sha256===copied.artifact.digest);if(!record)throw Error("production_phase_retained_record_missing");
     const executor=new FfmpegMediaExecutor({artifactStore:this.options.artifacts,runtime:this.options.runtime,utilityRoot:this.options.utilityRoot,inputBytes:{resolve:async ref=>same(ref,copied.artifact)?verifiedCompositionBytes(this.options.artifacts,copied.artifact,record,signal):undefined}});
     const probe=await executor.execute({kind:"probe",operation:"collect_stable_probe",inspection:"composition",media:copied.artifact},{taskId:run.task_id,correlationId:`correlation_${compositionDigest([phase_id,selection,"retained-audio-probe"]).slice(0,26)}`,signal});
     if(probe.kind!=="composition-source")throw Error("production_phase_retained_probe_missing");
     return {artifact:copied.artifact,record,evidence:historyJsonValueSchema.parse(compositionSourceEvidenceSchema.parse(probe.evidence)),materializations:[copied.source_receipt]};
    },signal);sources.splice(0,sources.length,...retained);
   }
   const scope=taskOwnershipScope(workspace);
   const creation=original?{operation_id:original.parent.operation_id,task_session_id:original.parent.task_session_id,admission_digest:compositionDigest(original.parent),identity_digest:original.parent.identity_digest,input_digest:original.parent.input_digest,source_kind:original.parent.source.kind}:undefined;
   owner=pipelineRunCompositionRecordSchema.parse({schema_version:1,id,execution_id:`pipeline_execution_${compositionDigest(id)}`,phase:{kind:"storyboard",phase_id,source_map:maps},run:identity,request,request_digest:checkpoint.request_sha256,workspace,scope,workspace_root_digest,snapshots:{provider:{id:trace.provider_snapshot_id,digest:trace.provider_snapshot_sha256},resources:draft.resource_bindings.map(binding=>binding.ref),models:[],...(creation?{creation}:{})},checkpoint,checkpoint_digest:compositionDigest(checkpoint),sources,document:draft,document_digest:compositionDigest(draft),variant:{id:"storyboard",revision:0,purpose:"preview",policy_version:"production-phase-v1"},styles:draft.resource_bindings.filter(binding=>binding.ref.kind==="style").map(binding=>binding.ref),budget:{schema_version:1,id:`phase_media_${compositionDigest(id)}`,parent:{id,digest:compositionDigest([identity,checkpoint,draft,policy])},policy_version:"production-phase-v1",composition:{max_attempts:1,max_input_bytes:256*1024*1024,max_output_bytes:512*1024*1024,max_duration_ms:600000},thumbnail:{max_attempts:1,max_input_bytes:512*1024*1024,max_output_bytes:24*1024*1024,max_duration_ms:30000}}});
   await store.admit(owner);
  }
  const continuity_sources:ContinuityGenerationSource[]=[];
  // The native snapshot already authenticates its exact role references and derivations.
  // Only standard production consumes materialized generic continuity sources.
  if (pipeline_id !== "short-drama") {
   for(const selection of continuitySourceSelectors(owner.document)){
    const source=owner.document.artifacts.find(row=>row.id===selection.original.id&&row.revision===selection.original.revision);
    if(!source||source.kind!=="image"&&source.kind!=="audio")throw Error("production_continuity_original_source_missing");
    const copied=await new DesktopPipelineSourceOwner(this.options).materialize({task_id:run.task_id,pipeline_id:pipeline_id,context:checkpoint.context,phase:"storyboard",kind:source.kind,source:selection},signal);
    if(!copied.generation_resource)throw Error("production_continuity_generation_resource_missing");
    continuity_sources.push({selection,artifact:copied.artifact,resource:copied.generation_resource,source_receipt:copied.source_receipt});
   }
   validateContinuityPreparation(owner.document,continuity_sources,run.task_id);
  }
  const targets=productionPhaseTargets(owner.document);
  const target_seal=productionPhaseTargetSealSchema.parse({schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:checkpoint.request_sha256,policy_digest:compositionDigest(policy),draft_digest:owner.document_digest,targets});
  const draft_ref=await this.options.resources.putJson(run.task_id,owner.document,signal);
  const assessment_ref=await this.options.resources.putJson(run.task_id,{schema_version:1,kind:"production-phase-assessment",phase_id,owner_id:owner.id,owner_digest:compositionDigest(owner),target_seal,work:{id:owner.document.id,revision:owner.document.revision,digest:owner.document_digest},assessment:{kind:"local-authored-storyboard",script:"exact-canonical-text",vision:"not-covered",transcription:"not-covered",provider_analysis:policy.assessment.mode==="local"?"not-authorized":"pending-original-allowance"},missing_audio:input.narration_requested?"Narration has not been synthesized":"Narration is disabled by the original request"},signal);
  const changedClock=!same(owner.document.shots.map(shot=>shot.duration_frames),input.shots.map(shot=>shot.duration_frames));
  const clock_evidence=changedClock?{schema_version:1 as const,sources:measuredClockSources(input.shots,owner.document.shots.map(shot=>{
   const selected=owner!.document.artifacts.find(artifact=>artifact.id===shot.selected_visual?.id&&artifact.revision===shot.selected_visual.revision);
   if(!selected||typeof selected.content!=="object"||selected.content===null)throw Error("production_phase_clock_original_visual_missing");
   return artifactRefSchema.parse(selected.content);
  }),owner.sources)}:undefined;
  const base={...(clock_evidence?{clock_evidence}:{}),...(continuity_sources.length?{continuity_sources}:{}),schema_version:1,phase_id,request_digest:checkpoint.request_sha256,draft:owner.document,draft_ref,assessment_ref,...(input.narration_requested?{missing_audio:"Narration has not been synthesized"}:{})};
  if(!this.options.styleScenes)return productionPhaseResultSchema.parse({...base,status:"unavailable",reason:"The original style renderer is unavailable; authored storyboard and selected sources are retained"});
  const publication=await this.options.composition.compose({phase:"storyboard",task_id:run.task_id,pipeline_id:pipeline_id,context:checkpoint.context,document:owner.document},signal);
  return productionPhaseResultSchema.parse({...base,status:"ready",proxy:publication.artifact,receipt_ref:publication.receipt_ref,owner_id:owner.id});
 }
 async reconcile(checkpoint:PipelineCheckpointV1,signal:AbortSignal){
  signal.throwIfAborted();const current=await this.options.checkpoints.load(checkpoint.task_id);
  if(!current||!same(current,checkpoint)||checkpoint.completed_stage!=="prepare_production"||checkpoint.next_stage!=="produce_assets")throw Error("production_phase_review_checkpoint_mismatch");
  const result=productionPhaseResultSchema.parse(checkpoint.context.production_preparation),run=await this.options.tasks.loadRun(checkpoint.task_id);
  if(!run||run.status!=="running")throw Error("production_phase_review_original_run_missing");
  if(run.origin?.kind==="creation"&&!this.options.review)throw Error("production_phase_session_review_binding_required");
  return this.options.review?.(checkpoint,result,signal);
 }
}

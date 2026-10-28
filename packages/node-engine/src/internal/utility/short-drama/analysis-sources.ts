import {z} from "zod";
import {assetAdoptionReceiptSchema,assetPackageSchema,resourceRefSchema,type ArtifactRef,type CreationDocumentV2} from "@onepix/domain";
import {creationAdoptedAssetAnalysisSourceSchema,creationGeneratedAnalysisSourceSchema,dramaVideoReceiptSchema,type CreationProductionAnalysisSource} from "@onepix/application";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import {GeneratedAnalysisSourceOwner} from "../task-session/creation-generated-analysis-source.js";
import {NativeAssetViewNodeStore} from "../assets/preparation-owner.js";
import {NativeDramaVideoStore} from "./video-owner.js";
import {NativeProductionStageStore} from "./records.js";
import {NativeProductionFiles,productionDigest} from "./files.js";
import type {ProductionViewOptions} from "./work-view.js";
const same=(a:unknown,b:unknown)=>productionDigest(a)===productionDigest(b),refs=z.array(resourceRefSchema).max(64);
/** Genuine native producer facts enter the existing analysis authorization, sampling and accounting path. */
export class NativeProductionAnalysisSources {
 private readonly options:ProductionViewOptions;
 constructor(options:ProductionViewOptions){this.options=options;}
 private async original(id:string,artifact:ArtifactRef,document:CreationDocumentV2,signal:AbortSignal){
  const options=this.options,admission=await options.originalAdmission(artifact.task_id);
  // This reader owns only native production stages. Other producers must reach
  // their own source verifier (or the verified final-output fallback).
  if(!admission||"kind"in admission.request||!["short-drama","asset-preparation"].includes(admission.request.pipeline_id))return undefined;
  const state=await options.state(id);
  if(!state||admission.task_session_id!==id||admission.document.id!==document.id||state.document.id!==document.id||admission.scope!==state.session.scope||admission.project_id!==state.session.project_id)throw Error("production_analysis_original_scope");
  const files=new NativeProductionFiles({...options,task_id:admission.task_id,admit:async()=>{throw Error("production_analysis_readonly");}}),stages=new NativeProductionStageStore({...options,admission}),source=async(selection:Record<string,unknown>,receipt:unknown)=>{const record=await files.resolveRecord(artifact,signal,128*1024*1024);return creationGeneratedAnalysisSourceSchema.parse({kind:"generated-publication",artifact,proof:{schema_version:2,task_session_id:id,scope:admission.scope==="global"?{kind:"global"}:{kind:"project",project_id:admission.project_id},work:{id:document.id,revision:document.revision,digest:productionDigest(document)},selection,record,media_type:artifact.kind==="video"?"video/mp4":"image/png",producer:{operation_id:admission.operation_id,admission_digest:productionDigest(admission),receipt,transformations:[]}}});};
  const assets=await stages.read("assets",signal);if(assets){const reference=resourceRefSchema.safeParse(assets),manifest=z.object({packages:refs}).passthrough().parse(reference.success?await files.readJson(reference.data,signal):assets);
   for(const ref of manifest.packages){const pkg=assetPackageSchema.parse(await files.readJson(ref,signal)),view=pkg.view_set.views.find(row=>same(row.media,artifact));if(!view)continue;
    const node=await new NativeAssetViewNodeStore({task_id:admission.task_id,artifacts:options.artifacts,admitRetention:async()=>{throw Error("production_analysis_readonly");}}).readNode(view.id,signal);if(!same(node,view))throw Error("production_analysis_original_node");
    const selection={kind:"asset-view",asset_id:pkg.asset_id,view_id:view.id,selected:ref,status:document.work_kind==="asset_preparation"&&document.packages.some(row=>same(row,ref))?"selected":"candidate"};
    if(view.origin.kind==="source"){
     const bindingId=view.origin.binding_id,binding=pkg.sources.find(row=>row.id===bindingId);if(!binding||binding.origin.kind!=="asset-version")return undefined;
     const receipt=assetAdoptionReceiptSchema.parse(await files.readJson(binding.origin.adoption,signal)),original=await options.adoptions?.load(receipt.id);
     if(!original?.receipt||!same(original.receipt,receipt)||receipt.target_task_id!==admission.task_id||receipt.target_work.id!==document.id||!same(receipt.target_scope,admission.scope==="global"?{kind:"global"}:{kind:"project",project_id:admission.project_id})||receipt.target_admission_digest!==productionDigest(admission)||!same(receipt.version,binding.origin.version)||!same(binding.source,artifact)||!receipt.entries.some(entry=>same(entry.target,artifact)))throw Error("production_analysis_original_adoption");
     const record=await files.resolveRecord(artifact,signal,128*1024*1024),{bytes}=await files.readArtifact(artifact,signal),media_type=bytes[0]===137&&new TextDecoder().decode(bytes.subarray(1,4))==="PNG"?"image/png":bytes[0]===255&&bytes[1]===216?"image/jpeg":new TextDecoder().decode(bytes.subarray(0,4))==="RIFF"&&new TextDecoder().decode(bytes.subarray(8,12))==="WEBP"?"image/webp":undefined;
     if(artifact.kind!=="image"||!media_type)throw Error("production_analysis_adopted_media");
     return creationAdoptedAssetAnalysisSourceSchema.parse({kind:"asset-version-adoption",artifact,proof:{schema_version:2,task_session_id:id,scope:receipt.target_scope,work:{id:document.id,revision:document.revision,digest:productionDigest(document)},selection,record,media_type,version:receipt.version,adoption:binding.origin.adoption}});
    }
    if(view.origin.kind!=="generation")return undefined;const evidence=z.object({operation_id:z.string(),call_id:z.string(),request_digest:z.string(),output_digest:z.string()}).passthrough().parse(await files.readJson(view.origin.evidence,signal));if(evidence.operation_id!==admission.operation_id||evidence.call_id!==view.origin.call_id||evidence.request_digest!==view.origin.request_digest||evidence.output_digest!==artifact.digest)throw Error("production_analysis_original_generation");
    return source(selection,view.origin.evidence);
   }
  }
  const selectedShot=document.work_kind==="video"?document.shots.find(shot=>{const selected=shot.selected_visual;return selected&&document.artifacts.some(row=>row.id===selected.id&&row.revision===selected.revision&&same(row.content,artifact));}):undefined;
  const selectedReference=async(reference:unknown)=>{
   if(document.work_kind!=="video"||!document.production)return{selected:reference,status:selectedShot?"selected":"candidate"};
   if(!document.production.snapshot)return{selected:reference,status:"candidate"};
   const snapshot=await stages.read("snapshot",signal),videos=await stages.read("videos",signal),videoSnapshot=videos?z.object({snapshot:resourceRefSchema}).passthrough().parse(await files.readJson(resourceRefSchema.parse(videos),signal)).snapshot:undefined;
   if(!same(snapshot??null,document.production.snapshot)&&!same(videoSnapshot??null,document.production.snapshot))throw Error("production_analysis_selection_snapshot");
   return{selected:document.production.snapshot,status:selectedShot?"selected":"candidate"};
  };
  const boards=await stages.read("storyboards",signal);if(boards){const manifest=z.object({storyboards:z.array(z.object({shot_id:z.string(),media:z.unknown(),generation_receipt:resourceRefSchema}).strict()).max(128),references:z.array(z.object({shot_id:z.string(),projection:resourceRefSchema}).passthrough()).max(128)}).passthrough().parse(await files.readJson(resourceRefSchema.parse(boards),signal)),board=manifest.storyboards.find(row=>same(row.media,artifact));if(board){const projection=manifest.references.find(row=>row.shot_id===board.shot_id);if(!projection)throw Error("production_analysis_original_node");const value=await files.readJson(projection.projection,signal),retained=z.object({board:z.unknown(),request:z.unknown(),receipt:z.unknown()}).passthrough().parse(await stages.read(`board_${productionDigest([admission.identity_digest,value])}`,signal));if(!same(retained.board,board)||!same(retained.receipt,await files.readJson(board.generation_receipt,signal)))throw Error("production_analysis_original_node");return source({kind:"storyboard",shot_id:board.shot_id,...await selectedReference(boards)},board.generation_receipt);}}
  const videos=await stages.read("videos",signal);if(videos){const manifest=z.object({receipts:z.array(dramaVideoReceiptSchema).max(128)}).passthrough().parse(await files.readJson(resourceRefSchema.parse(videos),signal)),receipt=manifest.receipts.find(row=>same(row.output,artifact));if(receipt){const retained=await new NativeDramaVideoStore({task_id:admission.task_id,artifacts:options.artifacts,admitRetention:async()=>{throw Error("production_analysis_readonly");}}).read(receipt.id,"result",signal);if(!same(receipt,retained)||receipt.operation_id!==admission.operation_id)throw Error("production_analysis_original_node");return source({kind:"clip",shot_id:receipt.shot_id,...await selectedReference(videos)},receipt.requests.at(-1)!.receipt);}}
  return undefined;
 }
 async source(id:string,artifact:ArtifactRef,signal:AbortSignal){const state=await this.options.state(id);if(!state)return undefined;return this.original(id,artifact,state.document,signal);}
 async verify(admission:CreationAdmissionV2,source:CreationProductionAnalysisSource,signal:AbortSignal,mode:"current"|"historical"){
  const id=admission.task_session_id,options=this.options,owner=new GeneratedAnalysisSourceOwner({artifacts:options.artifacts,current:async()=>{const state=await options.state(id);if(!state)throw Error("production_analysis_original_scope");return{task_session_id:id,scope:state.session.scope==="global"?{kind:"global"}:{kind:"project",project_id:state.session.project_id!},document:state.document};},...(options.readDocument?{readDocument:(revision:number,active:AbortSignal)=>options.readDocument!(id,revision,active)}:{}),readOriginal:(artifact,document,active)=>this.original(id,artifact,document,active)});return owner.verify(source,signal,mode);
 }
}

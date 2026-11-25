import { createHash } from "node:crypto";
import {originalPipelineStyleBudget,historicalCompositionTitlePolicy,type HistoricalCompositionParent} from "../composition/historical-scene-policy.js";
import { z } from "zod";
import { canonicalCreationValue, compositionExecutionBindingSchema, compositionExecutionIntentSchema, compositionExecutionJournalSchema, defaultCompositionInputBytes, shortDramaFinalCompositionBudgetPolicy, snapshotResourceOwnerInput, type CompositionExecutionAttempt, type CompositionExecutionStage } from "@onepix/application";
import { artifactRecordSchema, artifactRefSchema, creationDeliveryOutput, findStyleComponent, resourceRefSchema, sha256Schema, styleAssetDependencies, styleSourceRevisionSchema, type ArtifactRecord, type StyleSourceRevision } from "@onepix/domain";
import { compositionEvidenceSchema, mediaJobSchema, normalizedProbeSchema, planComposition, type CompositionEvidence, type CompositionJob, type MediaJob, type NormalizedProbe } from "@onepix/media";
import { FfmpegMediaExecutor, verifiedMediaOutputSchema, type VerifiedMediaOutput } from "@onepix/media/node";
import type { ArtifactStore, CompositionExecutionBinding, CompositionExecutionBudget, CompositionExecutionIntent, CompositionExecutionStore, CompositionExecutionVariant, CompositionThumbnailPolicy } from "@onepix/application";
import type { ArtifactRef, VideoCreationDocumentV2, ResourceRef, ResourceRevisionRef, ResourceScope, TaskId } from "@onepix/domain";
import type { CompositionScene, CompositionSourceBinding, IntendedArtifact } from "@onepix/media";
import type { VerifiedFfmpegRuntime } from "@onepix/media/node";
import type { FileStyleRenderAttemptStore, TaskResourceStore } from "@onepix/persistence";
import {stylePreviewTaskAdmissionSchema,type StylePreviewTaskAdmission} from "@onepix/library-management";
import {stylePreviewSourcePolicy} from "./style-representative-owner.js";
import {verifyOriginalStyleSceneEvidence} from "./style-scene-render-service.js";
/** Supplied only by the original host owner. This is not a model or IPC request. */
export interface AuthorizedCompositionExecution {
 readonly owner:{readonly kind:"creation"|"representative"|"pipeline-run";readonly id:string;readonly digest:string};
 readonly task_id:TaskId;
 readonly scope:ResourceScope;
 readonly document:VideoCreationDocumentV2;
 readonly document_digest:string;
 readonly work_ref:ResourceRef;
 readonly variant:CompositionExecutionVariant;
 readonly sources:readonly CompositionSourceBinding[];
 readonly source_receipts:readonly ResourceRef[];
 readonly scenes:readonly CompositionScene[];
 readonly scene_receipts:readonly ResourceRef[];
 readonly styles:readonly ResourceRevisionRef[];
 readonly output:IntendedArtifact;
 readonly thumbnail:CompositionThumbnailPolicy;
 readonly budget:CompositionExecutionBudget;
 /** Existing fixed-sample authority only; never persisted as a caller-selected policy. */
 readonly representative_admission?:StylePreviewTaskAdmission;
 /** Exact sources authenticated by the representative scene owner, not a caller-selected visibility flag. */
 readonly representative_style?:{readonly source:StyleSourceRevision;readonly components:readonly StyleSourceRevision[]};
 /** Owner authenticates original receipts; service grants only refs selected by the exact numeric job. */
 resolveBytes(reference:ArtifactRef|ResourceRef,signal:AbortSignal):Promise<Uint8Array|undefined>;
}
export interface CompositionExecutionAuthority {
 /** Original is a host-only comparison target; every boundary still resolves fresh authority. */
 resolve(intent:CompositionExecutionIntent,signal:AbortSignal,original?:CompositionExecutionBinding):Promise<AuthorizedCompositionExecution>;
 /** Host-only current owner/grant check for a derivative of an already committed video. */
 verifyDerivative?(binding:CompositionExecutionBinding,signal:AbortSignal):Promise<void>;
}
export interface CompositionExecutionServiceOptions {
 readonly styleRenderAttempts?:Pick<FileStyleRenderAttemptStore,"lookup">;
 readonly authority:CompositionExecutionAuthority;
 readonly store:CompositionExecutionStore;
 readonly resources:Pick<TaskResourceStore,"putJson"|"resolve">;
 readonly artifacts:ArtifactStore;
 readonly runtime:VerifiedFfmpegRuntime;
 readonly utilityRoot:string;
}

const canonical=(v:unknown)=>canonicalCreationValue(v);
const digest=(v:unknown)=>createHash("sha256").update(canonical(v)).digest("hex");
const byteDigest=(v:Uint8Array)=>createHash("sha256").update(v).digest("hex");
const same=(a:unknown,b:unknown)=>canonical(a)===canonical(b);
type VerifiedTitlePolicy=Readonly<{historicalTitleFallback:true}>;
const verifiedTitlePolicies=new WeakMap<VerifiedCompositionPublication,{readonly digest:string;readonly policy:VerifiedTitlePolicy}>();
/** A read-only fact from this exact fully verified publication, never a caller
 * flag. Cloning or changing the publication cannot transfer the producing policy. */
export function verifiedCompositionTitlePolicy(publication:VerifiedCompositionPublication):VerifiedTitlePolicy|undefined{
 const proof=verifiedTitlePolicies.get(publication);
 return proof&&proof.digest===digest(publication)?proof.policy:undefined;
}
type PresentationOwner=Pick<AuthorizedCompositionExecution,"owner"|"task_id"|"scope"|"document"|"document_digest"|"variant"|"budget"|"representative_style">;
type PublishedTitleProof=HistoricalCompositionParent|Pick<AuthorizedCompositionExecution,"representative_style">&{readonly representative_admission:StylePreviewTaskAdmission};
const representativeStyleSchema=z.object({source:styleSourceRevisionSchema,components:z.array(styleSourceRevisionSchema).max(64)}).strict();
/** Fixed library previews bind visible sample titles to their exact saved styles. A
 * representative label or arbitrary brief text alone never selects this path. */
export function representativeCompositionPresentation(owner:PresentationOwner,raw?:StylePreviewTaskAdmission):Parameters<typeof planComposition>[1]{
 if(!raw)return{};
 const admission=stylePreviewTaskAdmissionSchema.parse(raw),policy=stylePreviewSourcePolicy(admission.request.sample),shot=owner.document.shots[0],media=shot?.selected_visual&&owner.document.artifacts.find(value=>value.id===shot.selected_visual!.id&&value.revision===shot.selected_visual!.revision);
 const budget=admission.request.media_budget;
 const sampleOverlays = "overlays" in policy ? policy.overlays : undefined;
 if(owner.owner.kind!=="representative"||owner.owner.id!==admission.operation_id||owner.owner.digest!==digest(admission)||owner.task_id!==admission.task_id||!same(owner.scope,admission.scope)||admission.request.scene_digest!==digest({policy,style:admission.request.style})||!same(owner.variant,{id:"representative",revision:0,purpose:"preview",policy_version:policy.id})||!same(owner.budget,{schema_version:1,id:`style_media_${digest(admission)}`,parent:{id:admission.operation_id,digest:digest(admission)},policy_version:`${policy.id}:media-${budget.policy_version}`,composition:budget.composition,thumbnail:budget.thumbnail})||owner.document_digest!==digest(owner.document)||owner.document.id!==`style_preview_${admission.task_id}`||owner.document.revision!==0||owner.document.brief.title!==policy.title||!same(owner.document.brief.output,{schema_version:1,width:policy.width,height:policy.height,fps:policy.fps,duration_frames:policy.duration_frames,duration_tolerance_frames:0})||owner.document.shots.length!==1||shot?.id!=="representative"||shot.duration_frames!==policy.duration_frames||shot.caption!==policy.caption||shot.recipe||media?.kind!=="image"||media.digest!==policy.source.digest||!same(shot.overlays,sampleOverlays))throw Error("Representative explicit presentation differs from its fixed source policy");
 if(owner.representative_style){
  const proof=snapshotResourceOwnerInput(owner.representative_style,representativeStyleSchema),root=proof.source.metadata.ref;
  if(!same(root,admission.request.style)||!owner.document.resource_bindings.some(binding=>same(binding.ref,root)&&(binding.target_shot_id===undefined||binding.target_shot_id===shot.id)))throw Error("Representative Style proof belongs to another source");
  for(const source of [proof.source,...proof.components]){
   const {digest:claimed,...ref}=source.metadata.ref;
   if(digest({metadata:{...source.metadata,ref},body:source.body})!==claimed)throw Error("Representative Style proof differs from its exact source bytes");
  }
  const references=styleAssetDependencies(proof.source.body);
  if(proof.components.length!==references.length||new Set(proof.components.map(source=>canonical(source.metadata.ref))).size!==proof.components.length||proof.components.some(source=>!references.some(ref=>same(ref,source.metadata.ref))))throw Error("Representative Style proof differs from its exact component inventory");
  const body=proof.source.body,snapshots=proof.components.map(source=>({ref:source.metadata.ref,body:source.body}));
  if(body.schema_version===2&&body.style_type==="preset"){
   for(const slot of ["layout","brand","art","camera"] as const){const ref=body.spec[slot];if(ref)findStyleComponent(ref,slot,snapshots,root);}
   if(findStyleComponent(body.spec.layout,"layout",snapshots,root).spec.title_visible===false)return{};
  }else if(body.schema_version===2&&body.style_type==="layout"&&body.spec.title_visible===false)return{};
 }
 return sampleOverlays ? {} : {explicitPresentationTitles:[{shot_id:shot.id,title:policy.title}]};
}
const terminalSchema=z.object({schema_version:z.literal(1),execution_id:z.string(),binding_digest:sha256Schema,stage:z.enum(["composition","thumbnail"]),capture_ref:resourceRefSchema,artifact:artifactRefSchema,record:artifactRecordSchema,parent_receipt:resourceRefSchema.optional()}).strict();
type Terminal=z.infer<typeof terminalSchema>;
export interface VerifiedCompositionVideo {readonly artifact:ArtifactRef;readonly record:ArtifactRecord;readonly probe:NormalizedProbe;readonly evidence:CompositionEvidence;readonly capture_ref:ResourceRef;readonly receipt_ref:ResourceRef;}
export interface VerifiedCompositionThumbnail {readonly artifact:ArtifactRef;readonly record:ArtifactRecord;readonly image:{readonly width:number;readonly height:number;readonly hasAlpha:boolean};readonly capture_ref:ResourceRef;readonly receipt_ref:ResourceRef;}
export interface VerifiedCompositionPublication {readonly status:"ready";readonly binding:CompositionExecutionBinding;readonly receipt_ref:ResourceRef;readonly video:VerifiedCompositionVideo;readonly thumbnail:VerifiedCompositionThumbnail;}
export type CompositionExecutionResult=VerifiedCompositionPublication|{readonly status:"pending";readonly stage:CompositionExecutionStage;readonly reason:"unknown"|"publication";readonly binding:CompositionExecutionBinding};
export interface RetainedExportExecutionRequest {
 readonly original:CompositionExecutionBinding;
 readonly recovery_id:string;
 verifyAuthority(signal:AbortSignal):Promise<void>;
}
interface Prepared {authorized:AuthorizedCompositionExecution;binding:CompositionExecutionBinding;job:CompositionJob;}
interface RetainedPreparation {binding:CompositionExecutionBinding;job:CompositionJob;verifyRetained(signal:AbortSignal):Promise<void>;}
interface Committed {capture:VerifiedMediaOutput;terminal:Terminal;receipt_ref:ResourceRef;}
/** Shared deterministic host primitive. Scheduling and current-work adoption remain with original owners. */
export class CompositionExecutionService{
 readonly #options:CompositionExecutionServiceOptions;
 constructor(options:CompositionExecutionServiceOptions){if(!options.authority?.resolve)throw Error("Composition execution requires original owner authority");this.#options=options;}
 async #json(ref:ResourceRef,signal:AbortSignal):Promise<unknown>{
  const result=await this.#options.resources.resolve(ref,signal);signal.throwIfAborted();
  if(!same(result.reference,ref)||byteDigest(result.bytes)!==ref.digest||result.bytes.length!==result.size||result.mediaType!=="application/json")throw Error("Execution JSON byte identity differs");
  return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(result.bytes)) as unknown;
 }
 async #prepare(intent:CompositionExecutionIntent,signal:AbortSignal,original?:CompositionExecutionBinding):Promise<Prepared>{
  signal.throwIfAborted();const authorized=await this.#options.authority.resolve(intent,signal,original&&compositionExecutionBindingSchema.parse(original));signal.throwIfAborted();
  if(authorized.owner.kind!==intent.owner.kind||authorized.owner.id!==intent.owner.admission_id||typeof authorized.resolveBytes!=="function")throw Error("Composition original owner differs");
  const job=planComposition({document:authorized.document,sources:authorized.sources,scenes:authorized.scenes,output:authorized.output},representativeCompositionPresentation(authorized,authorized.representative_admission));
  if(authorized.document_digest!==digest(job.document)||!same(await this.#json(authorized.work_ref,signal),job.document))throw Error("Composition immutable work differs");
  for(const ref of [...authorized.source_receipts,...authorized.scene_receipts])await this.#json(ref,signal);
  const inputs:(ArtifactRef|ResourceRef)[]=job.sources.map(s=>s.artifact);
  for(const scene of job.scenes)for(const plane of scene.layers)if(plane.kind==="raster"||plane.kind==="image"){inputs.push(plane.artifact);if(plane.kind==="raster"&&plane.text)inputs.push(plane.text.measurement_ref);}
  const unique=[...new Map(inputs.map(ref=>[canonical(ref),ref])).values()];
  const job_ref=original?.job_ref??await this.#options.resources.putJson(authorized.task_id,job,signal);
  const binding=compositionExecutionBindingSchema.parse({schema_version:1,intent,owner_digest:authorized.owner.digest,task_id:authorized.task_id,scope:authorized.scope,document:job.document,document_digest:authorized.document_digest,work_ref:authorized.work_ref,variant:authorized.variant,sources:job.sources,source_receipts:authorized.source_receipts,scenes:job.scenes,scene_receipts:authorized.scene_receipts,styles:authorized.styles,inputs:unique,output_path:`media/${job.output.id}.mp4`,thumbnail_path:`media/${authorized.thumbnail.output.id}.png`,output:job.output,thumbnail:authorized.thumbnail,job_ref,job_digest:digest(job),budget:authorized.budget});
  if(!same(await this.#json(binding.job_ref,signal),job))throw Error("Composition numeric job differs");
  return{authorized,binding,job};
 }
 async reconcile(raw:CompositionExecutionIntent,signal:AbortSignal):Promise<CompositionExecutionResult>{
  const intent=compositionExecutionIntentSchema.parse(raw),prepared=await this.#prepare(intent,signal),{binding}=prepared;
  await this.#options.store.admit(binding);
  const composition=await this.#stage(prepared,"composition",signal);
  if(!composition)return this.#pending(binding,"composition");
  const thumbnail=await this.#stage(prepared,"thumbnail",signal,composition);
  if(!thumbnail)return this.#pending(binding,"thumbnail");
  if(composition.capture.kind!=="composition"||thumbnail.capture.kind!=="thumbnail")throw Error("Composition stage evidence differs");
  const receipt_ref=await this.#options.resources.putJson(binding.task_id,{schema_version:1,execution_id:binding.intent.execution_id,binding_digest:digest(binding),video_receipt:composition.receipt_ref,thumbnail_receipt:thumbnail.receipt_ref},signal);
  return this.#publication(binding,receipt_ref,composition,thumbnail);
 }
 async verify(intent:CompositionExecutionIntent,ref:ResourceRef,signal:AbortSignal):Promise<VerifiedCompositionPublication>{
  const checkedIntent=compositionExecutionIntentSchema.parse(intent),prepared=await this.#prepare(checkedIntent,signal);
  const journal=await this.#options.store.get(prepared.binding);
  if(!journal.attempts.composition?.terminal_ref||!journal.attempts.thumbnail?.terminal_ref)throw Error("Composition publication is pending");
  const result=await this.reconcile(checkedIntent,signal);if(result.status!=="ready")throw Error("Composition publication is pending");
  resourceRefSchema.parse(ref);if(!same(result.receipt_ref,ref))throw Error("Composition publication receipt differs");await this.#json(ref,signal);return result;
 }
 /**
  * Host-only proof reader. The caller authenticates the original completed owner;
  * this method proves its already committed output, without granting execution.
  * It never resolves an active authority, publishes missing data, or uses FFmpeg.
  */
 async verifyOriginal(intent:CompositionExecutionIntent,raw:CompositionExecutionBinding,ref:ResourceRef,signal:AbortSignal):Promise<VerifiedCompositionPublication>{
  const binding=compositionExecutionBindingSchema.parse(raw),prepared=await this.#prepare(compositionExecutionIntentSchema.parse(intent),signal);
  if(!same(prepared.binding,binding))throw Error("Composition original policy binding differs");
  return this.verifyPublished(binding,ref,signal,prepared.authorized.representative_admission?{representative_admission:prepared.authorized.representative_admission,...(prepared.authorized.representative_style?{representative_style:prepared.authorized.representative_style}:{})}:undefined);
 }
 async verifyPublished(raw:CompositionExecutionBinding,rawRef:ResourceRef,signal:AbortSignal,originalPolicy?:PublishedTitleProof):Promise<VerifiedCompositionPublication>{
  signal.throwIfAborted();
  const binding=compositionExecutionBindingSchema.parse(raw),ref=resourceRefSchema.parse(rawRef);
  if(ref.task_id!==binding.task_id)throw Error("Composition publication belongs to another task");
  const journal=compositionExecutionJournalSchema.parse(await this.#options.store.get(binding));
  if(!same(journal.binding,binding))throw Error("Composition execution binding conflict");
  const compositionAttempt=journal.attempts.composition,thumbnailAttempt=journal.attempts.thumbnail;
  if(!compositionAttempt?.terminal_ref||!thumbnailAttempt?.terminal_ref)throw Error("Composition publication is pending");
  const {job,producing}=await this.#publishedJob(binding,signal,originalPolicy);
  const composition=await this.#recover(binding,"composition",job,compositionAttempt,signal,undefined,true);
  if(!composition)throw Error("Composition publication is pending");
  const thumbnailJob=this.#job({binding,job},"thumbnail",composition);
  const thumbnail=await this.#recover(binding,"thumbnail",thumbnailJob,thumbnailAttempt,signal,composition,true);
  if(!thumbnail)throw Error("Composition publication is pending");
  const expected={schema_version:1,execution_id:binding.intent.execution_id,binding_digest:digest(binding),video_receipt:composition.receipt_ref,thumbnail_receipt:thumbnail.receipt_ref};
  if(!same(await this.#json(ref,signal),expected))throw Error("Composition publication receipt differs");
  signal.throwIfAborted();const publication=this.#publication(binding,ref,composition,thumbnail);
  if(producing?.historicalTitleFallback)verifiedTitlePolicies.set(publication,{digest:digest(publication),policy:Object.freeze({historicalTitleFallback:true})});
  return publication;
 }
 async #publishedJob(binding:CompositionExecutionBinding,signal:AbortSignal,originalPolicy?:PublishedTitleProof){
  if(originalPolicy&&"record"in originalPolicy){
   const parent=compositionExecutionJournalSchema.parse(await this.#options.store.get(originalPolicy.binding));
   if(!same(parent.binding,originalPolicy.binding)||digest(parent)!==originalPolicy.record.parent_journal_digest)throw Error("Original repair protected parent differs");
  }
  const sceneReceipts=[];
  for(const receipt of binding.scene_receipts)sceneReceipts.push(await this.#json(receipt,signal));
  const producing=originalPolicy&&"representative_admission"in originalPolicy?representativeCompositionPresentation({owner:{kind:binding.intent.owner.kind,id:binding.intent.owner.admission_id,digest:binding.owner_digest},task_id:binding.task_id,scope:binding.scope,document:binding.document,document_digest:binding.document_digest,variant:binding.variant,budget:binding.budget,...(originalPolicy.representative_style?{representative_style:originalPolicy.representative_style}:{})},originalPolicy.representative_admission):historicalCompositionTitlePolicy(binding,sceneReceipts,originalPolicy);
  const styleBinding=originalPolicy&&"record"in originalPolicy?originalPolicy.binding:binding;
  if(styleBinding.intent.owner.kind==="pipeline-run")for(const receipt of sceneReceipts){
   if(typeof receipt!=="object"||receipt===null||!("budget_id" in receipt))continue;
   await verifyOriginalStyleSceneEvidence(receipt,originalPipelineStyleBudget(styleBinding,String(receipt.budget_id)),{resources:this.#options.resources,...(this.#options.styleRenderAttempts?{attempts:this.#options.styleRenderAttempts}:{})},signal);
  }
  const job=planComposition({document:binding.document,sources:binding.sources,scenes:binding.scenes,output:binding.output},producing);
  if(binding.document_digest!==digest(job.document)||!same(await this.#json(binding.work_ref,signal),job.document))throw Error("Composition immutable work differs");
  if(binding.job_digest!==digest(job)||!same(await this.#json(binding.job_ref,signal),job))throw Error("Composition numeric job differs");
  for(const receipt of binding.source_receipts)await this.#json(receipt,signal);
  return {job,producing};
 }
 /** The original export and its exhausted attempt stay in their original journal. */
 async #retainedExport(request:RetainedExportExecutionRequest,signal:AbortSignal){
  signal.throwIfAborted();
  await request.verifyAuthority(signal);
  const original=compositionExecutionBindingSchema.parse(request.original);
  if(original.retained_export||original.intent.owner.kind!=="pipeline-run"||original.variant.purpose!=="export")throw Error("Retained export requires an original pipeline export");
  const journal=compositionExecutionJournalSchema.parse(await this.#options.store.get(original));
  if(!same(journal.binding,original))throw Error("Retained export original binding differs");
  const compositionAttempt=journal.attempts.composition,thumbnailAttempt=journal.attempts.thumbnail;
  if(!compositionAttempt?.capture_ref||!compositionAttempt.terminal_ref||thumbnailAttempt?.dispatch!=="dispatched"||thumbnailAttempt.capture_ref||thumbnailAttempt.terminal_ref||Date.now()<thumbnailAttempt.deadline_at)throw Error("Retained export requires a committed video and expired thumbnail without capture");
  const {job}=await this.#publishedJob(original,signal);
  const composition=await this.#recover(original,"composition",job,compositionAttempt,signal,undefined,true);
  if(!composition)throw Error("Retained export original video is missing");
  const policy="retained-export-thumbnail-v1";
  const execution_id=`retained_export_${digest([policy,original.intent.execution_id])}`;
  const thumbnailId=`art_${digest([execution_id,"thumbnail"]).slice(0,26)}`;
  const journalDigest=digest(journal);
  const binding=compositionExecutionBindingSchema.parse({...original,
   intent:{...original.intent,execution_id},
   thumbnail_path:`media/${thumbnailId}.png`,
   thumbnail:{...original.thumbnail,output:{...original.thumbnail.output,id:thumbnailId}},
   budget:{...original.budget,id:`${execution_id}_budget`,parent:{id:original.budget.id,digest:digest(original.budget)},policy_version:policy,
    composition:{...original.budget.composition,max_input_bytes:Math.min(original.budget.composition.max_input_bytes,defaultCompositionInputBytes)},
    thumbnail:{...original.budget.thumbnail,max_duration_ms:600_000}},
   retained_export:{recovery_id:request.recovery_id,original_execution_id:original.intent.execution_id,original_journal_digest:journalDigest,video_receipt:composition.receipt_ref},
  });
  const prepared:RetainedPreparation={binding,job,verifyRetained:async active=>{
   active.throwIfAborted();
   await request.verifyAuthority(active);
   if(digest(await this.#options.store.get(original))!==journalDigest||!same(await this.#recover(original,"composition",job,compositionAttempt,active,undefined,true),composition))throw Error("Retained export original evidence changed");
   active.throwIfAborted();
  }};
  return {prepared,composition};
 }
 async preflightRetainedExport(request:RetainedExportExecutionRequest,signal:AbortSignal):Promise<void>{
  const {prepared}=await this.#retainedExport(request,signal);
  await prepared.verifyRetained(signal);
 }
 async recoverRetainedExport(request:RetainedExportExecutionRequest,signal:AbortSignal):Promise<CompositionExecutionResult>{
  const {prepared,composition}=await this.#retainedExport(request,signal),{binding}=prepared;
  await prepared.verifyRetained(signal);
  await this.#options.store.admit(binding);
  const thumbnail=await this.#stage(prepared,"thumbnail",signal,composition);
  if(!thumbnail)return this.#pending(binding,"thumbnail");
  return this.#publication(binding,thumbnail.receipt_ref,composition,thumbnail);
 }
 async verifyRetainedExport(request:RetainedExportExecutionRequest&{readonly receipt_ref:ResourceRef},signal:AbortSignal):Promise<VerifiedCompositionPublication>{
  const {prepared,composition}=await this.#retainedExport(request,signal),{binding}=prepared;
  const {thumbnail:attempt}=(await this.#options.store.get(binding)).attempts;
  if(!attempt?.terminal_ref||!same(attempt.terminal_ref,resourceRefSchema.parse(request.receipt_ref)))throw Error("Retained export recovery receipt differs");
  const thumbnail=await this.#recover(binding,"thumbnail",this.#job(prepared,"thumbnail",composition),attempt,signal,composition,true);
  if(!thumbnail)throw Error("Retained export recovery publication is pending");
  await prepared.verifyRetained(signal);
  return this.#publication(binding,thumbnail.receipt_ref,composition,thumbnail);
 }
 #publication(binding:CompositionExecutionBinding,receipt_ref:ResourceRef,composition:Committed,thumbnail:Committed):VerifiedCompositionPublication{
  if(composition.capture.kind!=="composition"||thumbnail.capture.kind!=="thumbnail")throw Error("Composition stage evidence differs");
  return{status:"ready",binding,receipt_ref,video:{artifact:composition.terminal.artifact,record:composition.terminal.record,probe:normalizedProbeSchema.parse(composition.capture.probe),evidence:compositionEvidenceSchema.parse(composition.capture.evidence),capture_ref:composition.terminal.capture_ref,receipt_ref:composition.receipt_ref},thumbnail:{artifact:thumbnail.terminal.artifact,record:thumbnail.terminal.record,image:thumbnail.capture.image,capture_ref:thumbnail.terminal.capture_ref,receipt_ref:thumbnail.receipt_ref}};
 }
 async #pending(binding:CompositionExecutionBinding,stage:CompositionExecutionStage):Promise<CompositionExecutionResult>{const attempt=(await this.#options.store.get(binding)).attempts[stage];return{status:"pending",stage,reason:attempt?.capture_ref?"publication":"unknown",binding};}
 #job(prepared:Pick<Prepared,"binding"|"job">,stage:CompositionExecutionStage,parent?:Committed):MediaJob{
  if(stage==="composition")return prepared.job;if(!parent)throw Error("Thumbnail requires verified composition");
  const policy=prepared.binding.thumbnail;
  return mediaJobSchema.parse({kind:"compositionThumbnail",operation:"extract_verified_frame",video:parent.terminal.artifact,parent_frames:creationDeliveryOutput(prepared.job.document).duration_frames,frame:policy.frame,width:policy.width,height:policy.height,fit:policy.fit,output:policy.output});
 }
 async #revalidate(prepared:Prepared,stage:CompositionExecutionStage,signal:AbortSignal,parent?:Committed):Promise<Prepared>{
  const {binding}=prepared;
  if(stage!=="thumbnail"||!this.#options.authority.verifyDerivative){
   const fresh=await this.#prepare(binding.intent,signal,binding);
   if(!same(fresh.binding,binding))throw Error("Composition dispatch binding conflict");
   return fresh;
  }
  if(!parent)throw Error("Thumbnail requires verified composition");
  await this.#options.authority.verifyDerivative(binding,signal);
  const journal=await this.#options.store.get(binding),attempt=journal.attempts.composition;
  if(!attempt?.capture_ref||!attempt.terminal_ref)throw Error("Thumbnail original composition is not committed");
  const recovered=await this.#recover(binding,"composition",prepared.job,attempt,signal,undefined,true);
  if(!recovered||!same(recovered,parent))throw Error("Thumbnail original video publication differs");
  signal.throwIfAborted();
  return prepared;
 }
 async #stage(prepared:Prepared|RetainedPreparation,stage:CompositionExecutionStage,signal:AbortSignal,parent?:Committed):Promise<Committed|undefined>{
  const retained="verifyRetained" in prepared?prepared:undefined;
  if(retained&&stage!=="thumbnail")throw Error("Retained export authorizes only a thumbnail");
  const {binding}=prepared,job=this.#job(prepared,stage,parent),reserved=await this.#options.store.reserve(binding,stage);
  const recover=(attempt:CompositionExecutionAttempt,active:AbortSignal)=>this.#recover(binding,stage,job,attempt,active,parent,false,retained?.verifyRetained);
  if(reserved.attempt.dispatch!=="prepared")return recover(reserved.attempt,signal);
  const revalidate=async(active:AbortSignal)=>{
   if("verifyRetained" in prepared){await prepared.verifyRetained(active);return undefined;}
   return this.#revalidate(prepared,stage,active,parent);
  };
  const controller=new AbortController();const abort=()=>controller.abort(signal.reason??Error("Composition cancelled"));signal.addEventListener("abort",abort,{once:true});
  const remaining=reserved.attempt.deadline_at-Date.now(),timer=setTimeout(()=>controller.abort(Error("Composition execution elapsed budget exceeded")),Math.max(0,remaining));
  if(signal.aborted)abort();if(remaining<=0)controller.abort(Error("Composition execution elapsed budget exceeded"));
  const active=controller.signal;
  try{
   // Re-resolve authority under the reserved deadline immediately before dispatch.
   const fresh=await revalidate(active);
   const allowed=stage==="composition"?binding.inputs:[parent!.terminal.artifact],cache=new Map<string,Uint8Array>();let total=0;
   const inputBytes={resolve:async(ref:ArtifactRef|ResourceRef):Promise<Uint8Array|undefined>=>{
    active.throwIfAborted();const key=canonical(ref);if(!allowed.some(pin=>same(pin,ref)))throw Error("Composition input was not granted by original owner");
    const old=cache.get(key);if(old)return new Uint8Array(old);
    const raw=stage==="composition"?await fresh?.authorized.resolveBytes(ref,active):await this.#options.artifacts.get(binding.task_id,parent!.terminal.record.path);
    active.throwIfAborted();if(!(raw instanceof Uint8Array)||raw.buffer instanceof SharedArrayBuffer)throw Error("Composition exact input bytes are missing");
    if(raw.byteLength>binding.budget[stage].max_input_bytes-total)throw Error("Composition aggregate input byte budget exceeded");
    const bytes=new Uint8Array(raw);total+=bytes.length;
    if(byteDigest(bytes)!==ref.digest)throw Error("Composition original input bytes differ");cache.set(key,bytes);return new Uint8Array(bytes);
   }};
   const output=stage==="composition"?binding.output:binding.thumbnail.output,extension=stage==="composition"?"mp4":"png",path=`media/${output.id}.${extension}`;
   const artifacts:ArtifactStore={get:this.#options.artifacts.get.bind(this.#options.artifacts),list:this.#options.artifacts.list.bind(this.#options.artifacts),put:async request=>{
    active.throwIfAborted();if(request.task_id!==binding.task_id||request.path!==path||request.kind!==output.kind||request.bytes.length>binding.budget[stage].max_output_bytes)throw Error("Composition output violates admitted budget or path");
    const record=await this.#options.artifacts.put(request);active.throwIfAborted();return record;
   }};
   const executor=new FfmpegMediaExecutor({runtime:this.#options.runtime,utilityRoot:this.#options.utilityRoot,inputBytes,artifactStore:artifacts,verifiedOutput:async(capture,captureSignal)=>{
    this.#checkCapture(binding,stage,job,reserved.attempt,capture);
    await revalidate(captureSignal);
    captureSignal.throwIfAborted();const capture_ref=await this.#options.resources.putJson(binding.task_id,capture,captureSignal);
    captureSignal.throwIfAborted();await this.#options.store.capture(binding,stage,capture_ref);captureSignal.throwIfAborted();
   }});
   active.throwIfAborted();
   if(!await this.#options.store.claimDispatch(binding,stage,reserved.attempt.correlation_id))return recover((await this.#options.store.get(binding)).attempts[stage]!,active);
   active.throwIfAborted();
   const presentation="authorized" in prepared?representativeCompositionPresentation(prepared.authorized,prepared.authorized.representative_admission):undefined;
   await executor.execute(job,{taskId:binding.task_id,correlationId:reserved.attempt.correlation_id,signal:active,
    ...(job.kind==="composition"&&presentation?.explicitPresentationTitles?{compositionPresentationTitles:presentation.explicitPresentationTitles}:{}),
    ...(stage==="composition"&&binding.budget.policy_version===shortDramaFinalCompositionBudgetPolicy?{compositionMaxInputBytes:binding.budget.composition.max_input_bytes}:{}),
   });active.throwIfAborted();
   if(stage==="thumbnail"&&this.#options.authority.verifyDerivative&&!retained)await revalidate(active);
   return await recover((await this.#options.store.get(binding)).attempts[stage]!,active);
  }finally{clearTimeout(timer);signal.removeEventListener("abort",abort);}
 }
 #checkCapture(binding:CompositionExecutionBinding,stage:CompositionExecutionStage,job:MediaJob,attempt:CompositionExecutionAttempt,capture:VerifiedMediaOutput){
  const output=stage==="composition"?binding.output:binding.thumbnail.output,path=`media/${output.id}.${stage==="composition"?"mp4":"png"}`;
  const {digest:_digest,...intended}=capture.output;
  if(capture.kind!==stage||!same(capture.job,job)||capture.task_id!==binding.task_id||capture.correlation_id!==attempt.correlation_id||!same(intended,output)||capture.path!==path||capture.size>binding.budget[stage].max_output_bytes)throw Error("Original kernel capture differs from reserved execution");
 }
 async #recover(binding:CompositionExecutionBinding,stage:CompositionExecutionStage,job:MediaJob,attempt:CompositionExecutionAttempt,signal:AbortSignal,parent?:Committed,requireTerminal=false,verifyCommit?:(signal:AbortSignal)=>Promise<void>):Promise<Committed|undefined>{
  signal.throwIfAborted();if(requireTerminal&&(!attempt.capture_ref||!attempt.terminal_ref))throw Error("Composition publication is pending");if(!attempt.capture_ref)return undefined;
  const capture=verifiedMediaOutputSchema.parse(await this.#json(attempt.capture_ref,signal));this.#checkCapture(binding,stage,job,attempt,capture);
  if(attempt.terminal_ref&&this.#options.artifacts.getVerified){
   const claimed=terminalSchema.parse(await this.#json(attempt.terminal_ref,signal)),record=claimed.record;
   if(record.task_id!==capture.task_id||record.kind!==capture.output.kind||record.path!==capture.path||record.sha256!==capture.output.digest||record.size!==capture.size)throw Error("Published composition record differs from original capture");
   const terminal=terminalSchema.parse({schema_version:1,execution_id:binding.intent.execution_id,binding_digest:digest(binding),stage,capture_ref:attempt.capture_ref,artifact:capture.output,record,...(parent?{parent_receipt:parent.receipt_ref}:{})});
   if(!same(claimed,terminal))throw Error("Composition terminal receipt differs");
   // The original terminal pins the full record; one fresh guarded read proves
   // current metadata and bytes. A refusal cannot fall back to separate discovery.
   const bytes=await this.#options.artifacts.getVerified(artifactRecordSchema.parse(record));signal.throwIfAborted();
   if(!bytes||bytes.length!==capture.size||byteDigest(bytes)!==capture.output.digest)throw Error("Published composition bytes differ from original capture");
   return{capture,terminal,receipt_ref:attempt.terminal_ref};
  }
  const records=(await this.#options.artifacts.list(binding.task_id)).filter(record=>record.path===capture.path);
  if(!records.length){if(attempt.terminal_ref)throw Error("Committed composition output is missing");return undefined;}
  if(records.length!==1)throw Error("Composition output record is ambiguous");const record=artifactRecordSchema.parse(records[0]);
  if(record.task_id!==capture.task_id||record.kind!==capture.output.kind||record.sha256!==capture.output.digest||record.size!==capture.size)throw Error("Published composition record differs from original capture");
  const bytes=await this.#options.artifacts.get(binding.task_id,record.path);signal.throwIfAborted();
  if(!bytes||bytes.length!==capture.size||byteDigest(bytes)!==capture.output.digest)throw Error("Published composition bytes differ from original capture");
  const terminal=terminalSchema.parse({schema_version:1,execution_id:binding.intent.execution_id,binding_digest:digest(binding),stage,capture_ref:attempt.capture_ref,artifact:capture.output,record,...(parent?{parent_receipt:parent.receipt_ref}:{})});
  if(attempt.terminal_ref){if(!same(await this.#json(attempt.terminal_ref,signal),terminal))throw Error("Composition terminal receipt differs");return{capture,terminal,receipt_ref:attempt.terminal_ref};}
  await verifyCommit?.(signal);signal.throwIfAborted();
  const receipt_ref=await this.#options.resources.putJson(binding.task_id,terminal,signal);signal.throwIfAborted();await this.#options.store.complete(binding,stage,receipt_ref);return{capture,terminal,receipt_ref};
 }
}

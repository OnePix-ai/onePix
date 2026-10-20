import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalCreationValue, compositionExecutionBindingSchema, compositionExecutionIntentSchema, compositionExecutionJournalSchema, type CompositionExecutionAttempt, type CompositionExecutionStage } from "@onepix/application";
import { artifactRecordSchema, artifactRefSchema, resourceRefSchema, sha256Schema, type ArtifactRecord } from "@onepix/domain";
import { compositionEvidenceSchema, mediaJobSchema, normalizedProbeSchema, planComposition, type CompositionEvidence, type CompositionJob, type MediaJob, type NormalizedProbe } from "@onepix/media";
import { FfmpegMediaExecutor, verifiedMediaOutputSchema, type VerifiedMediaOutput } from "@onepix/media/node";
import type { ArtifactStore, CompositionExecutionBinding, CompositionExecutionBudget, CompositionExecutionIntent, CompositionExecutionStore, CompositionExecutionVariant, CompositionThumbnailPolicy } from "@onepix/application";
import type { ArtifactRef, VideoCreationDocumentV2, ResourceRef, ResourceRevisionRef, ResourceScope, TaskId } from "@onepix/domain";
import type { CompositionScene, CompositionSourceBinding, IntendedArtifact } from "@onepix/media";
import type { VerifiedFfmpegRuntime } from "@onepix/media/node";
import type { TaskResourceStore } from "@onepix/persistence";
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
const terminalSchema=z.object({schema_version:z.literal(1),execution_id:z.string(),binding_digest:sha256Schema,stage:z.enum(["composition","thumbnail"]),capture_ref:resourceRefSchema,artifact:artifactRefSchema,record:artifactRecordSchema,parent_receipt:resourceRefSchema.optional()}).strict();
type Terminal=z.infer<typeof terminalSchema>;
export interface VerifiedCompositionVideo {readonly artifact:ArtifactRef;readonly record:ArtifactRecord;readonly probe:NormalizedProbe;readonly evidence:CompositionEvidence;readonly capture_ref:ResourceRef;readonly receipt_ref:ResourceRef;}
export interface VerifiedCompositionThumbnail {readonly artifact:ArtifactRef;readonly record:ArtifactRecord;readonly image:{readonly width:number;readonly height:number;readonly hasAlpha:boolean};readonly capture_ref:ResourceRef;readonly receipt_ref:ResourceRef;}
export interface VerifiedCompositionPublication {readonly status:"ready";readonly binding:CompositionExecutionBinding;readonly receipt_ref:ResourceRef;readonly video:VerifiedCompositionVideo;readonly thumbnail:VerifiedCompositionThumbnail;}
export type CompositionExecutionResult=VerifiedCompositionPublication|{readonly status:"pending";readonly stage:CompositionExecutionStage;readonly reason:"unknown"|"publication";readonly binding:CompositionExecutionBinding};
interface Prepared {authorized:AuthorizedCompositionExecution;binding:CompositionExecutionBinding;job:CompositionJob;}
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
  const job=planComposition({document:authorized.document,sources:authorized.sources,scenes:authorized.scenes,output:authorized.output});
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
  return this.verifyPublished(binding,ref,signal);
 }
 async verifyPublished(raw:CompositionExecutionBinding,rawRef:ResourceRef,signal:AbortSignal):Promise<VerifiedCompositionPublication>{
  signal.throwIfAborted();
  const binding=compositionExecutionBindingSchema.parse(raw),ref=resourceRefSchema.parse(rawRef);
  if(ref.task_id!==binding.task_id)throw Error("Composition publication belongs to another task");
  const journal=compositionExecutionJournalSchema.parse(await this.#options.store.get(binding));
  if(!same(journal.binding,binding))throw Error("Composition execution binding conflict");
  const compositionAttempt=journal.attempts.composition,thumbnailAttempt=journal.attempts.thumbnail;
  if(!compositionAttempt?.terminal_ref||!thumbnailAttempt?.terminal_ref)throw Error("Composition publication is pending");
  const job=planComposition({document:binding.document,sources:binding.sources,scenes:binding.scenes,output:binding.output});
  if(binding.document_digest!==digest(job.document)||!same(await this.#json(binding.work_ref,signal),job.document))throw Error("Composition immutable work differs");
  if(binding.job_digest!==digest(job)||!same(await this.#json(binding.job_ref,signal),job))throw Error("Composition numeric job differs");
  for(const receipt of [...binding.source_receipts,...binding.scene_receipts])await this.#json(receipt,signal);
  const composition=await this.#recover(binding,"composition",job,compositionAttempt,signal,undefined,true);
  if(!composition)throw Error("Composition publication is pending");
  const thumbnailJob=this.#job({binding,job},"thumbnail",composition);
  const thumbnail=await this.#recover(binding,"thumbnail",thumbnailJob,thumbnailAttempt,signal,composition,true);
  if(!thumbnail)throw Error("Composition publication is pending");
  const expected={schema_version:1,execution_id:binding.intent.execution_id,binding_digest:digest(binding),video_receipt:composition.receipt_ref,thumbnail_receipt:thumbnail.receipt_ref};
  if(!same(await this.#json(ref,signal),expected))throw Error("Composition publication receipt differs");
  signal.throwIfAborted();return this.#publication(binding,ref,composition,thumbnail);
 }
 #publication(binding:CompositionExecutionBinding,receipt_ref:ResourceRef,composition:Committed,thumbnail:Committed):VerifiedCompositionPublication{
  if(composition.capture.kind!=="composition"||thumbnail.capture.kind!=="thumbnail")throw Error("Composition stage evidence differs");
  return{status:"ready",binding,receipt_ref,video:{artifact:composition.terminal.artifact,record:composition.terminal.record,probe:normalizedProbeSchema.parse(composition.capture.probe),evidence:compositionEvidenceSchema.parse(composition.capture.evidence),capture_ref:composition.terminal.capture_ref,receipt_ref:composition.receipt_ref},thumbnail:{artifact:thumbnail.terminal.artifact,record:thumbnail.terminal.record,image:thumbnail.capture.image,capture_ref:thumbnail.terminal.capture_ref,receipt_ref:thumbnail.receipt_ref}};
 }
 async #pending(binding:CompositionExecutionBinding,stage:CompositionExecutionStage):Promise<CompositionExecutionResult>{const attempt=(await this.#options.store.get(binding)).attempts[stage];return{status:"pending",stage,reason:attempt?.capture_ref?"publication":"unknown",binding};}
 #job(prepared:Pick<Prepared,"binding"|"job">,stage:CompositionExecutionStage,parent?:Committed):MediaJob{
  if(stage==="composition")return prepared.job;if(!parent)throw Error("Thumbnail requires verified composition");
  const policy=prepared.binding.thumbnail;
  return mediaJobSchema.parse({kind:"compositionThumbnail",operation:"extract_verified_frame",video:parent.terminal.artifact,parent_frames:prepared.job.output_spec.duration_frames,frame:policy.frame,width:policy.width,height:policy.height,fit:policy.fit,output:policy.output});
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
 async #stage(prepared:Prepared,stage:CompositionExecutionStage,signal:AbortSignal,parent?:Committed):Promise<Committed|undefined>{
  const {binding}=prepared,job=this.#job(prepared,stage,parent),reserved=await this.#options.store.reserve(binding,stage);
  if(reserved.attempt.dispatch!=="prepared")return this.#recover(binding,stage,job,reserved.attempt,signal,parent);
  const controller=new AbortController();const abort=()=>controller.abort(signal.reason??Error("Composition cancelled"));signal.addEventListener("abort",abort,{once:true});
  const remaining=reserved.attempt.deadline_at-Date.now(),timer=setTimeout(()=>controller.abort(Error("Composition execution elapsed budget exceeded")),Math.max(0,remaining));
  if(signal.aborted)abort();if(remaining<=0)controller.abort(Error("Composition execution elapsed budget exceeded"));
  const active=controller.signal;
  try{
   // Re-resolve authority under the reserved deadline immediately before dispatch.
   const fresh=await this.#revalidate(prepared,stage,active,parent);
   const allowed=stage==="composition"?binding.inputs:[parent!.terminal.artifact],cache=new Map<string,Uint8Array>();let total=0;
   const inputBytes={resolve:async(ref:ArtifactRef|ResourceRef):Promise<Uint8Array|undefined>=>{
    active.throwIfAborted();const key=canonical(ref);if(!allowed.some(pin=>same(pin,ref)))throw Error("Composition input was not granted by original owner");
    const old=cache.get(key);if(old)return new Uint8Array(old);
    const raw=stage==="composition"?await fresh.authorized.resolveBytes(ref,active):await this.#options.artifacts.get(binding.task_id,parent!.terminal.record.path);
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
    await this.#revalidate(prepared,stage,captureSignal,parent);
    captureSignal.throwIfAborted();const capture_ref=await this.#options.resources.putJson(binding.task_id,capture,captureSignal);
    await this.#options.store.capture(binding,stage,capture_ref);captureSignal.throwIfAborted();
   }});
   active.throwIfAborted();
   if(!await this.#options.store.claimDispatch(binding,stage,reserved.attempt.correlation_id))return this.#recover(binding,stage,job,(await this.#options.store.get(binding)).attempts[stage]!,active,parent);
   active.throwIfAborted();
   await executor.execute(job,{taskId:binding.task_id,correlationId:reserved.attempt.correlation_id,signal:active});active.throwIfAborted();
   if(stage==="thumbnail"&&this.#options.authority.verifyDerivative)await this.#revalidate(prepared,stage,active,parent);
   return await this.#recover(binding,stage,job,(await this.#options.store.get(binding)).attempts[stage]!,active,parent);
  }finally{clearTimeout(timer);signal.removeEventListener("abort",abort);}
 }
 #checkCapture(binding:CompositionExecutionBinding,stage:CompositionExecutionStage,job:MediaJob,attempt:CompositionExecutionAttempt,capture:VerifiedMediaOutput){
  const output=stage==="composition"?binding.output:binding.thumbnail.output,path=`media/${output.id}.${stage==="composition"?"mp4":"png"}`;
  const {digest:_digest,...intended}=capture.output;
  if(capture.kind!==stage||!same(capture.job,job)||capture.task_id!==binding.task_id||capture.correlation_id!==attempt.correlation_id||!same(intended,output)||capture.path!==path||capture.size>binding.budget[stage].max_output_bytes)throw Error("Original kernel capture differs from reserved execution");
 }
 async #recover(binding:CompositionExecutionBinding,stage:CompositionExecutionStage,job:MediaJob,attempt:CompositionExecutionAttempt,signal:AbortSignal,parent?:Committed,requireTerminal=false):Promise<Committed|undefined>{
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
  const receipt_ref=await this.#options.resources.putJson(binding.task_id,terminal,signal);await this.#options.store.complete(binding,stage,receipt_ref);return{capture,terminal,receipt_ref};
 }
}

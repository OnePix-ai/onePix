import {createHash} from "node:crypto";
import {z} from "zod";
import {assetAdoptionReceiptSchema,artifactRefSchema,assetSourceBindingSchema,type ArtifactRef,type ArtifactRecord,type AssetVersionManifestV1,type ResourceRef,type AssetSourceBindingV1,type AssetPreparationPlanV1} from "@onepix/domain";
import {canonicalCreationValue,type ArtifactStore,type AssetAdoptionAdmissionV1,type CreationSessionStore} from "@onepix/application";
import {assetWorkspaceCommandSchema,type CreationJournalStore,type CreationJournalEventV2} from "@onepix/agent-contracts";
import {FileAssetAdoptionStore,FileAssetPublicationStore,FileCreationJournalStore,FileCreationSessionStore,FileWorkspaceOwnerStore,type TaskResourceStore} from "@onepix/persistence";
import {CompositionError} from "@onepix/media";
import {MediaExecutionError} from "@onepix/media/node";
import {inspectPng} from "@onepix/media/node";
import {readAdoptedPackageImages} from "./adopted-package-images.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex"),same=(a:unknown,b:unknown)=>hash(a)===hash(b),bytesHash=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
class InvalidAdoptedImage extends Error {}
export type AdoptedImageReference = {entry_id:string;artifact:ArtifactRef;binding?:AssetSourceBindingV1|undefined;};
export interface AdoptedImageSource {adoption:ResourceRef;adoption_id:string;entry_id:string;receipt_digest:string;version:AssetVersionManifestV1["asset"]&{digest:string};task_id:string;work_id:string;scope:AssetAdoptionAdmissionV1["request"]["target_scope"];artifact:ArtifactRef;record:ArtifactRecord;media_type:string;binding?:AssetSourceBindingV1;asset?:Pick<AssetPreparationPlanV1["assets"][number],"definition"|"recipe">;}
export const adoptedImageReference=({entry_id,artifact,binding}:AdoptedImageSource):AdoptedImageReference=>({entry_id,artifact,...(binding?{binding}:{})});
export type PlanningAdoptedImage=AdoptedImageReference&Pick<AdoptedImageSource,"version"|"asset">;
export interface ImageOptions {root:string;resources:Pick<TaskResourceStore,"resolve">&Partial<Pick<TaskResourceStore,"putJson">>;artifacts:Pick<ArtifactStore,"get"|"list">&Partial<Pick<ArtifactStore,"put"|"getVerified">>;authorize?(admission:AssetAdoptionAdmissionV1,signal:AbortSignal,mode:"read"|"write"):Promise<void>;inspectImage?(artifact:ArtifactRef,record:ArtifactRecord,signal:AbortSignal):Promise<{width:number;height:number;exif_orientation:number}>;}
/** A bounded derivation from an immutable task-local adoption; original receipt targets stay unchanged. */
export class NativeAdoptedImages {
 constructor(readonly options:ImageOptions){}
 private async original(id:string,signal:AbortSignal,mode:"read"|"write"){
  signal.throwIfAborted();if(mode==="write"&&!this.options.authorize)throw Error("adopted_image_effect_authority_required");const state=await new FileAssetAdoptionStore(this.options.root).load(id);if(!state?.receipt)throw Error("adopted_image_original_missing");await this.options.authorize?.(state.admission,signal,mode);
  const publication=await new FileAssetPublicationStore(this.options.root).findPublication(state.receipt.version),saved=await new FileAssetPublicationStore(this.options.root).load(publication.operation_id),manifest=saved?.intent.manifest;
  if(!manifest||hash(publication)!==state.receipt.publication_digest||hash(manifest)!==state.receipt.version.digest||state.admission.request_digest!==hash(state.admission.request))throw Error("adopted_image_manifest_changed");
  return {state,receipt:state.receipt,manifest};
 }
 private async images(id:string,signal:AbortSignal,write:boolean){
  const {state,receipt,manifest}=await this.original(id,signal,write?"write":"read");
  if(manifest.content.kind==="subject"){
   const images=await readAdoptedPackageImages(this.options,receipt,manifest,signal);
   await this.options.authorize?.(state.admission,signal,"read");signal.throwIfAborted();return images;
  }
  const entry=manifest.entries.find(row=>row.id===(manifest.content.kind==="media"?manifest.content.entry_id:""));if(!entry||entry.metadata.kind!=="image"||entry.byte_count>16*1024*1024||!["image/png","image/jpeg","image/webp"].includes(entry.media_type))return [];
  if(state.image_rejection)throw new InvalidAdoptedImage("adopted_image_rejected");
  if(!write&&!state.image_materialization)return [];
  const selected=receipt.entries.find(row=>row.entry_id===entry.id);if(!selected||selected.transform!=="identity"||selected.source_digest!==entry.digest||selected.target.digest!==entry.digest||selected.target.task_id!==receipt.target_task_id)throw Error("adopted_image_original_mismatch");
  const extension=entry.media_type==="image/jpeg"?"jpg":entry.media_type==="image/webp"?"webp":entry.media_type==="image/png"?"png":undefined;if(!extension)throw new InvalidAdoptedImage("adopted_image_media_type");
  const artifact=artifactRefSchema.parse({schema_version:1,task_id:receipt.target_task_id,kind:"image",digest:entry.digest,id:`art_${hash({adoption:id,entry:entry.id,taskId:receipt.target_task_id}).slice(0,26)}`}),path=`asset-adoptions/${id}/${entry.id}.${extension}`;
  if(state.image_materialization&&!same(state.image_materialization.images,[{entry_id:entry.id,artifact}]))throw Error("adopted_image_conversion_changed");
  if("kind"in selected.target&&!same(selected.target,artifact))throw Error("adopted_image_original_mismatch");
  const value=!("kind"in selected.target)?await this.options.resources.resolve(selected.target,signal):undefined;
  if(value&&(value.mediaType!==entry.media_type||value.size!==entry.byte_count||value.bytes.length!==entry.byte_count||bytesHash(value.bytes)!==entry.digest))throw new InvalidAdoptedImage("adopted_image_resource_changed");
  const records=(await this.options.artifacts.list(receipt.target_task_id)).filter(row=>row.path===path);if(records.length>1)throw Error("adopted_image_record_changed");
  const admit=async()=>{signal.throwIfAborted();await this.options.authorize?.(state.admission,signal,"write");if(!same((await new FileAssetAdoptionStore(this.options.root).load(id))?.receipt,receipt))throw Error("adopted_image_original_changed");};
  let record=records[0];
  if(!record){
   if(!write)throw Error("adopted_image_record_missing");
   if("kind"in selected.target)throw Error("adopted_image_record_missing");
   if(!value)throw Error("adopted_image_resource_missing");
   // Check format before retention; the deterministic inspector below also checks dimensions.
   this.assertFormat(value.bytes,entry.media_type);if(entry.media_type==="image/png")this.validatePng(value.bytes,{width:entry.metadata.width,height:entry.metadata.height,maxBytes:16*1024*1024});
   await admit();if(!this.options.artifacts.put)throw Error("adopted_image_writer_required");record=await this.options.artifacts.put({task_id:receipt.target_task_id,path,kind:"image",bytes:value.bytes,admit});
  }
  if(record.task_id!==receipt.target_task_id||record.kind!=="image"||record.sha256!==entry.digest||record.size!==entry.byte_count)throw Error("adopted_image_record_changed");
  const bytes=this.options.artifacts.getVerified?await this.options.artifacts.getVerified(record):await this.options.artifacts.get(receipt.target_task_id,path);if(!bytes||bytes.length!==entry.byte_count||bytesHash(bytes)!==entry.digest)throw Error("adopted_image_bytes_changed");this.assertFormat(bytes,entry.media_type);
  if(this.options.inspectImage){const image=await this.options.inspectImage(artifact,record,signal);if(image.width!==entry.metadata.width||image.height!==entry.metadata.height)throw new InvalidAdoptedImage("adopted_image_dimensions_changed");}else if(entry.media_type==="image/png")this.validatePng(bytes,{width:entry.metadata.width,height:entry.metadata.height,maxBytes:16*1024*1024});else if(write)throw Error("adopted_image_inspector_required");
  let adoption=state.image_materialization?.receipt;
  if(write&&!adoption){if(!this.options.resources.putJson)throw Error("adopted_image_writer_required");adoption=await this.options.resources.putJson(receipt.target_task_id,receipt,signal,admit);}
  if(!adoption)throw Error("adopted_image_receipt_missing");const proof=await this.options.resources.resolve(adoption,signal);if(proof.mediaType!=="application/json"||proof.bytes.length>1_000_000||bytesHash(proof.bytes)!==adoption.digest||!same(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(proof.bytes)),receipt))throw Error("adopted_image_receipt_changed");
  if(write){await admit();await new FileAssetAdoptionStore(this.options.root).recordImages(id,{receipt:adoption,images:[{entry_id:entry.id,artifact}],receipt_digest:hash(receipt),manifest_digest:receipt.version.digest},admit);}
  await this.options.authorize?.(state.admission,signal,"read");signal.throwIfAborted();return [{adoption,adoption_id:id,entry_id:entry.id,receipt_digest:hash(receipt),version:receipt.version,task_id:receipt.target_task_id,work_id:receipt.target_work.id,scope:receipt.target_scope,artifact,record,media_type:entry.media_type}];
 }
 private validatePng(bytes:Uint8Array,options:Parameters<typeof inspectPng>[1]){try{return inspectPng(bytes,options);}catch{throw new InvalidAdoptedImage("adopted_image_decode_invalid");}}
 private assertFormat(bytes:Uint8Array,mime:string){const ascii=(start:number,end:number)=>new TextDecoder().decode(bytes.subarray(start,end));if(!(mime==="image/png"&&bytes[0]===137&&ascii(1,4)==="PNG"||mime==="image/jpeg"&&bytes[0]===255&&bytes[1]===216||mime==="image/webp"&&ascii(0,4)==="RIFF"&&ascii(8,12)==="WEBP"))throw new InvalidAdoptedImage("adopted_image_media_type");}
 async isImage(id:string,signal:AbortSignal){const {manifest}=await this.original(id,signal,"read");return manifest.content.kind==="media"&&manifest.entries.some(row=>row.id===(manifest.content.kind==="media"?manifest.content.entry_id:"")&&row.metadata.kind==="image"&&row.byte_count<=16*1024*1024&&["image/png","image/jpeg","image/webp"].includes(row.media_type));}
 async prepare(id:string,signal:AbortSignal):Promise<AdoptedImageReference[]>{
  try{return (await this.images(id,signal,true)).map(adoptedImageReference);}catch(error){
   if(signal.aborted||!(error instanceof InvalidAdoptedImage||error instanceof CompositionError||error instanceof MediaExecutionError&&(error.diagnostic.code==="MEDIA_INPUT_INVALID")))throw error;
   const {state,receipt}=await this.original(id,signal,"write");if(state.image_materialization)throw error;const admit=()=>this.options.authorize!(state.admission,signal,"write");await new FileAssetAdoptionStore(this.options.root).rejectImages(id,{code:"asset_adopted_image_invalid",retryable:false,receipt_digest:hash(receipt),manifest_digest:receipt.version.digest},admit);throw error;
  }
 }
 async rejection(id:string,signal:AbortSignal){const {state,receipt}=await this.original(id,signal,"read");return state.image_rejection?{schema_version:1,status:"failed",code:state.image_rejection.code,retryable:true,original_derivation_terminal:true,same_source_retryable:false,adoption_committed:true,adoption_receipt:receipt}:undefined;}
 async read(id:string,signal:AbortSignal):Promise<AdoptedImageSource[]>{return this.images(id,signal,false);}
}
/** Read-only journal authority shared by draft verification and all composition source consumers. */
export async function resolveCreationAdoptedImage(options:ImageOptions&{sessions?:CreationSessionStore;journal?:CreationJournalStore},sessionId:string,ref:ArtifactRef,signal=new AbortController().signal,documentRevision?:number,expectedImage?:AdoptedImageReference):Promise<AdoptedImageSource|undefined>{
 if(expectedImage&&!same(expectedImage.artifact,ref))return undefined;
 const sessions=options.sessions??new FileCreationSessionStore(options.root),journal=options.journal??new FileCreationJournalStore(options.root),state=await sessions.get(sessionId),owner=await new FileWorkspaceOwnerStore(options.root).get(sessionId);if(!state||!owner||owner.task_id!==ref.task_id)return undefined;
 if(owner.revoked||owner.source_read_revoked||!same(owner.scope,state.session.scope==="global"?{kind:"global"}:{kind:"project",project_id:state.session.project_id}))throw Error("adopted_image_scope_denied");
 const document=documentRevision===undefined?state.document:await sessions.getDocument(sessionId,documentRevision);if(!document||document.id!==state.document.id)return undefined;
 const events:CreationJournalEventV2[]=[];if(!journal.visit)throw Error("adopted_image_journal_required");await journal.visit(sessionId,event=>{if(events.length>=10000)throw Error("adopted_image_journal_limit");events.push(event);});const byId=new Map(events.map(row=>[row.event_id,row]));
 for(const event of [...events].reverse()){
  const observed=event.payload;if((observed.type!=="action.observation"&&observed.type!=="action.reconciliation")||observed.status!=="succeeded")continue;
  const action=byId.get(observed.action_event_id),a=action?.payload;if(!action||a?.type!=="action.intent")continue;const decision=byId.get(a.decision_event_id),d=decision?.payload;if(!decision||d?.type!=="model.decision"||d.decision.type!=="command"||d.decision.tool.id!=="assets.adopt")continue;
  if([event,action,decision].some(row=>row.task_session_id!==sessionId)||observed.operation_id!==a.operation_id||observed.continuation_id!==a.continuation_id||a.continuation_id!==d.continuation_id||decision.sequence>=action.sequence||action.sequence>=event.sequence||event.document_revision!==action.document_revision||action.document_revision!==decision.document_revision||event.stage!==action.stage||action.stage!==decision.stage)continue;
  const raw=observed.output;if(!raw||typeof raw!=="object"||Array.isArray(raw))continue;const {asset_package:_package,adopted_images,...body}=raw,parsed=assetAdoptionReceiptSchema.safeParse(body);if(!parsed.success)continue;
  if(!Array.isArray(adopted_images)||!adopted_images.some(row=>row&&typeof row==="object"&&"artifact"in row&&same(row.artifact,ref)&&(!expectedImage||same(row,expectedImage))))continue;
  const receipt=parsed.data,command=assetWorkspaceCommandSchema.parse(d.decision.input),key=hash({task_session_id:sessionId,operation_id:a.operation_id}),expected=`asset_adopt_${hash({task:`agtask_${hash(sessionId).slice(0,32)}`,key}).slice(0,40)}`,saved=await new FileAssetAdoptionStore(options.root).load(expected);
  const originalDocument=await sessions.getDocument(sessionId,action.document_revision);
  if(command.operation!=="adopt"||receipt.id!==expected||!saved?.receipt||!same(saved.receipt,receipt)||!same(command.version,receipt.version)||receipt.target_task_id!==owner.task_id||receipt.target_work.id!==document.id||receipt.target_work.revision!==action.document_revision||receipt.target_work.revision>document.revision||!originalDocument||receipt.target_work.digest!==hash(originalDocument)||!same(receipt.target_scope,owner.scope))throw Error("adopted_image_original_action_mismatch");
  const source=(await new NativeAdoptedImages({...options,authorize:async()=>{const latest=await new FileWorkspaceOwnerStore(options.root).get(sessionId);if(!same(latest,owner))throw Error("adopted_image_scope_changed");}}).read(receipt.id,signal)).find(row=>same(row.artifact,ref)&&(!expectedImage||same(adoptedImageReference(row),expectedImage)));
  if(!source||!adopted_images.some(row=>same(row,adoptedImageReference(source))))throw Error("adopted_image_conversion_missing");return source;
 }return undefined;
}
/** Project current image facts without granting new access, copying files or losing same-pixel view bindings. */
export async function resolveCreationAdoptedImages(options:ImageOptions&{sessions?:CreationSessionStore;journal?:CreationJournalStore},sessionId:string,documentRevision:number,signal:AbortSignal):Promise<PlanningAdoptedImage[]>{
 const sessions=options.sessions??new FileCreationSessionStore(options.root),journal=options.journal??new FileCreationJournalStore(options.root),state=await sessions.get(sessionId);
 if(!state||state.document.revision!==documentRevision)throw Error("adopted_image_document_changed");
 const refs=new Set(state.document.artifacts.flatMap(row=>{const parsed=artifactRefSchema.safeParse(row.content);return row.kind==="image"&&parsed.success?[hash(parsed.data)]:[];}));
 const schema=z.object({entry_id:z.string().min(1).max(128),artifact:artifactRefSchema,binding:assetSourceBindingSchema.optional()}).strict(),candidates=new Map<string,AdoptedImageReference>();
 let count=0;if(!journal.visit)throw Error("adopted_image_journal_required");
 await journal.visit(sessionId,event=>{
  signal.throwIfAborted();if(++count>10000)throw Error("adopted_image_journal_limit");
  const observed=event.payload;if(event.task_session_id!==sessionId||(observed.type!=="action.observation"&&observed.type!=="action.reconciliation")||observed.status!=="succeeded")return;
  const output=observed.output;if(!output||typeof output!=="object"||Array.isArray(output)||!Array.isArray(output.adopted_images))return;
  for(const raw of output.adopted_images){const parsed=schema.safeParse(raw);if(!parsed.success||!refs.has(hash(parsed.data.artifact)))continue;candidates.set(hash(parsed.data),parsed.data);if(candidates.size>128)throw Error("adopted_image_planning_limit");}
 });
 const images:PlanningAdoptedImage[]=[];
 for(const image of candidates.values()){
  const source=await resolveCreationAdoptedImage({...options,sessions,journal},sessionId,image.artifact,signal,documentRevision,image);
  if(source)images.push({...adoptedImageReference(source),version:source.version,...(source.asset?{asset:source.asset}:{})});
 }
 const latest=await sessions.get(sessionId);if(!latest||latest.document.revision!==documentRevision||latest.document.id!==state.document.id)throw Error("adopted_image_document_changed");
 signal.throwIfAborted();return images;
}

import {assetEntrySchema,assetVersionManifestSchema,artifactRefSchema,MANAGED_ASSET_ROOT_ID,sameResourceScope,type ResourceScope,type AssetPublicationV1,type AssetVersionRefV1,type AssetVersionEntryV1,type AssetVersionManifestV1} from "@onepix/domain";
import {AssetLocationService,AssetPublicationService,assetPublicationIntentSchema,compileMediaAssetManifest,compileMaterialText,compileMaterialMetadataRevision,selectMaterialPage,materialActionSchema,materialValueSchema,type MaterialManagementPort,type MaterialRowV1,type ArtifactStore,type AssetPublicationIntentV1} from "@onepix/application";
import {FileMaterialManagementStore,FileAssetPublicationStore,FileAssetCatalogStore,FileAssetReferenceStore,materialSourceOwnerId,type TaskWorkspaceStore,type ManualMaterialOperationV1} from "@onepix/persistence";
import {productionDigest} from "../short-drama/files.js";
import {assertManagedAssetBinding,NativeAssetPublicationPayload,ManagedAssetPublicationOutput,nativeAssetPayloadDigest} from "./publication-owner.js";
import type {NativeAssetPackageReader} from "./package-reader.js";
import {AssetLocationOwner} from "./location-owner.js";
const same=(a:unknown,b:unknown)=>productionDigest(a)===productionDigest(b);
const publicationId=(id:string)=>id.replace("material_operation_","material_publication_");
interface Options {recoverPending?:(scope:ResourceScope,signal:AbortSignal,check:()=>Promise<void>)=>Promise<number>;deletion?:MaterialManagementPort;root:string;store:FileMaterialManagementStore;artifacts:ArtifactStore;workspaces:Pick<TaskWorkspaceStore,"load"|"create">;clock:{now():Date};verifyStaged(intent:AssetPublicationIntentV1,signal:AbortSignal):Promise<void>;packages:NativeAssetPackageReader;rootBinding(scope:ResourceScope):Promise<AssetPublicationV1["root_binding"]>;inspect(artifact:import("@onepix/domain").ArtifactRef,record:import("@onepix/domain").ArtifactRecord,signal:AbortSignal):Promise<AssetVersionEntryV1["metadata"]>;}
/** Explicit user admissions; publication storage owners are not Agent tasks or sessions. */
export class NativeManualMaterialService {
 readonly publications:FileAssetPublicationStore;readonly catalog:FileAssetCatalogStore;readonly references:FileAssetReferenceStore;
 constructor(readonly options:Options){this.publications=new FileAssetPublicationStore(options.root);this.catalog=new FileAssetCatalogStore(options.root);this.references=new FileAssetReferenceStore(options.root);}
 async verifyIntent(raw:AssetPublicationIntentV1,signal:AbortSignal=new AbortController().signal){
  signal.throwIfAborted();const intent=assetPublicationIntentSchema.parse(raw),id=intent.operation_id.replace("material_publication_","material_operation_"),original=await this.options.store.operation(id);
  if(!original?.intent||!same(original.intent,intent)||intent.source_task_id!==materialSourceOwnerId(id)||intent.source_authorization_digest!==original.request_digest||intent.target_admission_digest!==productionDigest(original.root_binding)||!same(await this.options.rootBinding(original.scope),original.root_binding)||intent.version.digest!==productionDigest(intent.manifest)||intent.payload_digest!==nativeAssetPayloadDigest(intent.manifest))throw Error("material_original_admission_invalid");
 }
 private async row(version:AssetVersionRefV1):Promise<MaterialRowV1>{
  const publication=await this.publications.findPublication(version),state=await this.publications.load(publication.operation_id);if(!state)throw Error("material_publication_missing");const manifest=state.intent.manifest;
  const original=publication.operation_id.startsWith("material_publication_")?await this.options.store.operation(publication.operation_id.replace("material_publication_","material_operation_")):undefined;
  const entry=manifest.content.kind==="media"?manifest.entries.find(e=>manifest.content.kind==="media"&&e.id===manifest.content.entry_id):undefined;
  const catalog=await this.catalog.list(version.scope),tasks=new Set<string>();for(const row of catalog.entries.filter(r=>r.version.asset_id===version.asset_id))for(const edge of await this.references.forVersion(row.version))if(edge.relation!=="publication"&&edge.from.task_id)tasks.add(edge.from.task_id);
  return{version,name:manifest.name,description:manifest.metadata?.description??"",kind:manifest.content.kind==="subject"?"subject":entry!.metadata.kind as MaterialRowV1["kind"],source:await this.origin(version),reference_count:tasks.size,updated_at:original?.created_at??null};
 }
 private async origin(version:AssetVersionRefV1):Promise<MaterialRowV1["source"]>{
  let current=version;for(let depth=0;depth<2048;depth++){
   const edge=(await this.references.forVersion(current)).find(row=>row.relation==="publication"),state=edge?await this.publications.load(edge.from.id):undefined;if(!state)throw Error("material_origin_missing");
   if(!state.intent.operation_id.startsWith("material_publication_"))return "task";
   const original=await this.options.store.operation(state.intent.operation_id.replace("material_publication_","material_operation_"));if(!original)throw Error("material_origin_missing");
   if(original.action.kind==="import"||original.action.kind==="edit"&&original.action.replacement_import)return "imported";if(original.action.kind==="create")return "manual";
   if(!state.intent.manifest.derived_from)return "manual";current=state.intent.manifest.derived_from;
  }throw Error("material_origin_limit");
 }
 private async compiled(original:ManualMaterialOperationV1,signal:AbortSignal){
  const action=original.action;if(action.kind!=="create"&&action.kind!=="import"&&action.kind!=="edit")throw Error("material_mutation_invalid");
  const old=action.kind==="edit"?await this.publications.findPublication(action.version):undefined,source=old?await this.options.packages.open(old,signal):undefined;
  const identity={scope:original.scope,asset_id:action.kind==="edit"?action.version.asset_id:`material_${original.id.slice(-32)}`},revision=action.kind==="edit"?action.version.revision+1:1;
  let manifest:AssetVersionManifestV1,files:ReadonlyMap<string,Uint8Array>=new Map(),snapshot:import("@onepix/persistence").MaterialImportRecordV1|undefined;
  if(action.kind==="create"||action.kind==="edit"&&action.text!==undefined){
   if(source&&source.content.kind!=="media")throw Error("material_text_replacement_requires_media");
   ({manifest,files}=await compileMaterialText({...identity,revision,name:action.name,description:action.description,text:action.kind==="create"?action.text:action.text!,...(action.kind==="edit"?{derived_from:action.version}:{})}));
  }else if(action.kind==="import"||action.kind==="edit"&&action.replacement_import){
   if(source&&source.content.kind!=="media")throw Error("material_replacement_requires_media");
   snapshot=await this.options.store.imported(action.kind==="import"?action.handle:action.replacement_import!);
   if(!snapshot||snapshot.operation_id!==original.id||!same(snapshot.scope,original.scope)||!same(snapshot.root_binding,original.root_binding))throw Error("material_import_scope_mismatch");
   const record=snapshot.record,metadata:AssetVersionEntryV1["metadata"]=record.kind==="document"?{kind:"document"}:await this.options.inspect(artifactRefSchema.parse({schema_version:1,id:`art_${productionDigest(record).slice(0,26)}`,task_id:record.task_id,kind:record.kind,digest:record.sha256}),record,signal);
   const extensions:Record<string,string>={"text/plain":"txt","application/pdf":"pdf","application/vnd.openxmlformats-officedocument.wordprocessingml.document":"docx","image/png":"png","image/jpeg":"jpg","image/webp":"webp","audio/wav":"wav","audio/mpeg":"mp3","audio/mp4":"m4a","video/mp4":"mp4"};
   const entry=assetEntrySchema.parse({id:"media",path:`media.${extensions[snapshot.media_type]}`,digest:record.sha256,byte_count:record.size,media_type:snapshot.media_type,role:"media",required:true,metadata});
   manifest=assetVersionManifestSchema.parse({...compileMediaAssetManifest({asset:{...identity,revision},name:action.name,entry}),metadata:{description:action.description},...(action.kind==="edit"?{derived_from:action.version}:{})});
  }else{
   if(!source||action.kind!=="edit")throw Error("material_source_missing");const definitions=new Map<string,Uint8Array>();for(const e of source.entries)if(e.role==="definition")definitions.set(e.id,await this.options.packages.readEntry(old!,e,signal));
   ({manifest,files}=await compileMaterialMetadataRevision({source,source_version:action.version,name:action.name,description:action.description,definition_bytes:definitions}));
  }
  const read=async(entry:AssetVersionEntryV1,active:AbortSignal)=>{if(files.has(entry.id))return files.get(entry.id)!;if(snapshot){const bytes=await this.options.artifacts.getVerified?.(snapshot.record);if(!bytes)throw Error("material_snapshot_missing");return bytes;}if(!old)throw Error("material_source_missing");return this.options.packages.readEntry(old,entry,active);};
  const withStream=async<T>(entry:AssetVersionEntryV1,consume:(reader:import("@onepix/application").ProductionMediaReaderV1&{size:number;sha256:string})=>Promise<T>,active:AbortSignal):Promise<T>=>{
   if(files.has(entry.id)){const bytes=files.get(entry.id)!;return consume({size:bytes.length,sha256:entry.digest,stat:async()=>{throw Error("material_memory_stat_unavailable");},read:async(buffer,offset,length,position)=>{const chunk=bytes.subarray(position,position+length);buffer.set(chunk,offset);return{bytesRead:chunk.length};},verify:async()=>undefined});}
   if(snapshot){if(!this.options.artifacts.withVerifiedSource)throw Error("material_stream_required");return this.options.artifacts.withVerifiedSource(snapshot.record,reader=>consume({...reader,size:snapshot!.record.size,sha256:snapshot!.record.sha256}),active);}
   if(!old)throw Error("material_source_missing");return this.options.packages.withEntry(old,entry,consume,active);
  };
  return{manifest,read,withStream};
 }
 readonly execute:MaterialManagementPort=async(raw,context,signal,check)=>{
  const action=materialActionSchema.parse(raw),scope=context.task_scope;signal.throwIfAborted();await check();
  if("version"in action&&!sameResourceScope(action.version.scope,scope))throw Error("material_scope_denied");
  if(action.kind==="operation"){const row=await this.options.store.status(action.operation_id);if(row&&!sameResourceScope(row.scope,scope))throw Error("material_scope_denied");return row?.result??{kind:row?"pending":"missing",operation_id:action.operation_id};}
  if(action.kind==="delete_impact"||action.kind==="delete"){if(!this.options.deletion)throw Error("material_deletion_unavailable");return this.options.deletion(action,context,signal,check);}
  const locations=new AssetLocationService(new AssetLocationOwner({publications:this.publications,reader:this.options.packages,authorize:async version=>{await check();return action.kind==="rebind"?this.options.rootBinding(version.scope):(await this.publications.loadLocation(version)).binding;}}));
  if(action.kind==="rebind"){
   const location=await this.publications.loadLocation(action.version),current=await this.options.rootBinding(scope);
   // A settled response can be lost. Recheck the exact closure without allocating a new revision on replay.
   if(same(location.binding,current)){
    await this.options.packages.verifyPublication(await this.publications.findPublication(action.version),signal,current);await check();
    if(!same(await this.options.rootBinding(scope),current))throw Error("asset_root_rebind_changed");
   }else await locations.rebind({version:action.version,expected_revision:action.expected_location_revision},signal);
   return{kind:"rebound",version:action.version};
  }
  const pendingDeletes=action.kind==="list"?await this.options.recoverPending?.(scope,signal,check)??0:0;
  const catalog=await this.catalog.list(scope);
  if(action.kind==="list"){const rows=[];for(const row of catalog.entries)if(row.selected&&!await this.references.deletion(row.version)&&!(await this.references.lifecycle(row.version)).archived)rows.push(await this.row(row.version));await check();const page=await selectMaterialPage(scope,catalog.revision,rows,action.filter);return pendingDeletes?{...page,pending_delete_count:pendingDeletes}:page;}
  if(action.kind==="read"){
   const publication=await this.publications.findPublication(action.version),state=await this.publications.load(publication.operation_id);if(!state?.receipt)throw Error("material_publication_missing");
   const manifest=state.intent.manifest,status=await locations.verify(action.version,signal),location=await this.publications.loadLocation(action.version);let text:string|null=null;
   const entry=manifest.content.kind==="media"?manifest.entries.find(e=>manifest.content.kind==="media"&&e.id===manifest.content.entry_id):undefined;
   if(status.status==="available"&&entry?.media_type==="text/plain"&&entry.byte_count<=262144)text=new TextDecoder("utf-8",{fatal:true}).decode(await this.options.packages.readEntry(publication,entry,signal));await check();
   return materialValueSchema.parse({kind:"detail",row:await this.row(action.version),manifest,text,files_status:status.status,location_revision:location.revision,versions:catalog.entries.filter(r=>r.version.asset_id===action.version.asset_id).map(r=>r.version),current_version:catalog.entries.find(r=>r.selected&&r.version.asset_id===action.version.asset_id)?.version??null});
  }
  const completed=await this.options.store.resultFor(action,scope);if(completed)return completed;
  const previous=await this.options.store.operation(action.operation_id);
  if(previous&&(!same(previous.action,action)||!same(previous.scope,scope)))throw Error("material_operation_conflict");if(previous?.result)return previous.result;
  if(!previous&&action.kind==="edit"&&!catalog.entries.some(r=>r.selected&&same(r.version,action.version)))return{kind:"rejected",reason:"revision_conflict",applied:false};
  if(previous&&previous.root_binding.root_id!==MANAGED_ASSET_ROOT_ID){
   const committed=await this.publications.load(publicationId(previous.id));
   const receipt=committed?.receipt;
   if(receipt&&same(previous.intent,committed.intent)&&catalog.entries.some(row=>row.selected&&same(row.version,receipt.version))){
    return this.options.store.complete(previous.id,{kind:"saved",operation_id:previous.id,version:receipt.version},check);
   }
   throw Error("asset_publication_requires_new_operation");
  }
  const binding=await this.options.rootBinding(scope);assertManagedAssetBinding(binding);
  const original=await this.options.store.reserve({id:action.operation_id,scope,root_binding:binding,action,user_operation_id:context.operation_id,created_at:context.timestamp},check);
  assertManagedAssetBinding(original.root_binding);
  const compiled=await this.compiled(original,signal);
  const request={schema_version:1 as const,operation_id:publicationId(original.id),source_task_id:materialSourceOwnerId(original.id),source_work:{id:original.id,revision:0,digest:original.request_digest},manifest:compiled.manifest,target_scope:scope,expected_catalog_revision:original.intent?.expected_catalog_revision??catalog.revision};
  const intent=assetPublicationIntentSchema.parse({schema_version:1,operation_id:request.operation_id,source_task_id:request.source_task_id,source_work:request.source_work,manifest:request.manifest,expected_catalog_revision:request.expected_catalog_revision,version:{...compiled.manifest.asset,digest:productionDigest(compiled.manifest)},publication_task_id:`task_${productionDigest(["manual-publication",original.id]).slice(0,26)}`,root_binding:original.root_binding,request_digest:productionDigest(request),payload_digest:nativeAssetPayloadDigest(compiled.manifest),source_authorization_digest:original.request_digest,target_admission_digest:productionDigest(original.root_binding)});
  // request has target_scope, which belongs to the admission request rather than its retained intent.
  await this.options.store.retainIntent(original.id,intent,check);
  const authority={admit:async()=>{await check();return intent;},revalidate:async(value:AssetPublicationIntentV1,active:AbortSignal)=>{await check();await this.verifyIntent(value,active);}};
  const publication=await new AssetPublicationService({store:this.publications,authority,payload:new NativeAssetPublicationPayload({artifacts:this.options.artifacts,workspaces:this.options.workspaces,clock:this.options.clock,source:{read:(_i,e,a)=>compiled.read(e,a),withStream:(_i,e,c,a)=>compiled.withStream(e,c,a)},revalidate:authority.revalidate}),output:new ManagedAssetPublicationOutput({store:this.publications,artifacts:this.options.artifacts,verifyStaged:this.options.verifyStaged}),catalog:{select:(value,expected,active)=>this.catalog.select(value,compiled.manifest,expected,active,action.kind==="edit"?action.version:undefined)}}).publish(request,signal);
  return this.options.store.complete(original.id,{kind:"saved",operation_id:original.id,version:publication.version},check);
 };
}

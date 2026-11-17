import {z} from "zod";
import {assetPackageSchema,assetDefinitionSchema,assetVersionRefSchema,MANAGED_ASSET_ROOT_ID,type AssetPackageV1} from "@onepix/domain";
import {AssetPublicationService,assetPublicationIntentSchema,assetPreparationPipelineInputSchema,shortDramaPipelineInputSchema,compileAssetPackagePublication,type AssetPublicationIntentV1} from "@onepix/application";
import {creationAdmissionIdentity,creationAdmissionAuthorization,type CreationAdmissionV2} from "@onepix/agent-contracts";
import {assertCreationAdmissionNotCancelled} from "../task-session/creation-cancellation.js";
import type {FileAssetPublicationStore,FileAssetCatalogStore,TaskWorkspaceStore} from "@onepix/persistence";
import {inspectPng} from "@onepix/media/node";
import {assertManagedAssetBinding,NativeAssetPublicationPayload,ManagedAssetPublicationOutput,nativeAssetPayloadDigest} from "./publication-owner.js";
import {NativeAssetViewNodeStore} from "./preparation-owner.js";
import {NativeProductionStageStore} from "../short-drama/records.js";
import {NativeProductionFiles,productionDigest} from "../short-drama/files.js";
import type {NativeAssetPreparationOptions} from "./preparation-services.js";
import type {NativeAssetPackageReader} from "./package-reader.js";
interface Options extends Pick<NativeAssetPreparationOptions,"entry"|"artifacts"|"resources"|"manifest"> {
 sources:Required<Pick<NonNullable<NativeAssetPreparationOptions["sources"]>,"verify"|"reusableVersion">>;
 publications:FileAssetPublicationStore;catalog:FileAssetCatalogStore;workspaces:Pick<TaskWorkspaceStore,"load"|"create">;clock:{now():Date};packages:Pick<NativeAssetPackageReader,"verifyPublication">;
 verifyStaged(intent:AssetPublicationIntentV1,signal:AbortSignal):Promise<void>;
 binding(admission:CreationAdmissionV2,signal:AbortSignal):Promise<AssetPublicationIntentV1["root_binding"]>;
}
const reuseSchema=z.object({kind:z.literal("asset-readonly-version"),package:assetPackageSchema,version:assetVersionRefSchema}).strict();
const same=(a:unknown,b:unknown)=>productionDigest(a)===productionDigest(b),proofSchema=z.object({package:assetPackageSchema,intent:assetPublicationIntentSchema}).strict();
/** Bridges prepared native views into the existing independent asset publication transaction. No model or dispatcher. */
export class NativePreparedAssetPublication {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 private async grant(admission:CreationAdmissionV2,signal:AbortSignal,live=true){
  const original=await this.options.entry().originalAdmission(admission.task_id);if(!same(original??null,admission)||admission.identity_digest!==productionDigest(creationAdmissionIdentity(admission))||admission.input_digest!==productionDigest(admission.request)||"kind"in admission.request)throw Error("asset_publication_original_grant");
  const input=admission.request.pipeline_id==="asset-preparation"?assetPreparationPipelineInputSchema.parse(admission.request.input):admission.request.pipeline_id==="short-drama"?{...shortDramaPipelineInputSchema.parse(admission.request.input).asset_preparation,work:shortDramaPipelineInputSchema.parse(admission.request.input).work}:undefined;
  if(!input?.plan.publish||input.work.id!==admission.document.id||input.work.revision!==admission.document.revision||input.work.digest!==productionDigest(admission.document))throw Error("asset_publication_original_grant");
  if(admission.scope==="global"&&!admission.local_tool_policy?.asset_publication?.write_global)throw Error("asset_publication_global_write_not_granted");
  if(live){const state=await this.options.entry().sessions.get(admission.task_session_id),operation=state?.operations.find(row=>row.id===admission.operation_id);if(!state||!operation||!operation.dispatched_at||operation.cancel_requested_at||!["running","dispatched"].includes(operation.status)||!same(state.document,admission.document)||operation.capability!==admission.request.pipeline_id||operation.input_digest!==admission.input_digest||!same(operation.authorization,creationAdmissionAuthorization(admission)))throw Error("asset_publication_original_grant");await assertCreationAdmissionNotCancelled(admission,this.options.entry().journal);}
  signal.throwIfAborted();return input;
 }
 private files(admission:CreationAdmissionV2){return new NativeProductionFiles({...this.options,task_id:admission.task_id,admit:async()=>{await this.grant(admission,new AbortController().signal);}});}
 private stages(admission:CreationAdmissionV2){return new NativeProductionStageStore({...this.options,admission,originalAdmission:id=>this.options.entry().originalAdmission(id)});}
 private key(operation:string){return `publication_${productionDigest(operation)}`;}
 private async compile(admission:CreationAdmissionV2,pkg:AssetPackageV1,revision:number,signal:AbortSignal){
  const files=this.files(admission),input=await this.grant(admission,signal),expected=input.plan.assets.find(row=>row.definition.asset_id===pkg.asset_id),nodes=new NativeAssetViewNodeStore({task_id:admission.task_id,artifacts:this.options.artifacts,admitRetention:async()=>{throw Error("asset_publication_readonly");}});
  if(!expected||pkg.task_id!==admission.task_id||!same(pkg.scope,expected.definition.scope)||!same(pkg.view_set.recipe,expected.recipe)||!same(assetDefinitionSchema.parse(await files.readJson(pkg.definition,signal)),expected.definition))throw Error("asset_publication_original_package");
  return compileAssetPackagePublication(pkg,revision,{verifyPackage:async(value,active)=>{for(const view of value.view_set.views){if(!same(await nodes.readNode(view.id,active),view))throw Error("asset_publication_original_node");await files.readArtifact(view.media,active);}for(const source of value.sources)await this.options.sources.verify(admission,source,active);},read:async(ref,active)=>{
   if("kind"in ref){const {bytes}=await files.readArtifact(ref,active);if(ref.kind!=="image")throw Error("asset_publication_media_kind");const source=pkg.sources.find(row=>same(row.source,ref)),buffer=Buffer.from(bytes),png=buffer.length>=24&&buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));let width:number,height:number,media_type:"image/png"|"image/jpeg"|"image/webp";
    if(png){width=buffer.readUInt32BE(16);height=buffer.readUInt32BE(20);inspectPng(bytes,{width,height,maxBytes:16*1024*1024});media_type="image/png";}
    else{if(!source)throw Error("asset_publication_image_proof");width=source.image.width;height=source.image.height;media_type=bytes[0]===255&&bytes[1]===216?"image/jpeg":buffer.toString("ascii",0,4)==="RIFF"&&buffer.toString("ascii",8,12)==="WEBP"?"image/webp":(()=>{throw Error("asset_publication_image_proof");})();}
    return{bytes,media_type,metadata:{kind:"image",width,height}};
   }
   const value=await this.options.resources.resolve(ref,active);if(value.mediaType!=="application/json")throw Error("asset_publication_json_proof");return{bytes:value.bytes,media_type:"application/json",metadata:{kind:"json"}};
  }},signal);
 }
 async preflight(admission:CreationAdmissionV2,signal:AbortSignal){
  await this.grant(admission,signal);
  const binding=await this.options.binding(admission,signal);
  if(binding.scope.kind!==admission.scope||binding.scope.kind==="project"&&binding.scope.project_id!==admission.project_id)throw Error("asset_publication_scope");
  const stages=this.stages(admission);
  for(const row of await this.options.artifacts.list(admission.task_id)){
   const key=/^production\/stages\/(publication_[a-f0-9]{64})\.json$/u.exec(row.path)?.[1];
   if(!key)continue;
   const proof=z.union([proofSchema,reuseSchema]).parse(await stages.read(key,signal));
   if("intent"in proof&&proof.intent.root_binding.root_id!==MANAGED_ASSET_ROOT_ID){
    const prior=await this.options.publications.load(proof.intent.operation_id);
    if(!prior?.receipt||!same(prior.intent,proof.intent))throw Error("asset_publication_requires_new_operation");
   }
  }
 }
 private reuseKey(pkg:AssetPackageV1){return this.key(productionDigest(["read-only-version",pkg.id,pkg.revision]));}
 async publish(admission:CreationAdmissionV2,raw:AssetPackageV1,signal:AbortSignal){
  const input=await this.grant(admission,signal),pkg=assetPackageSchema.parse(raw);
  const selectedAsset=input.plan.assets.find(row=>row.definition.asset_id===pkg.asset_id),reusable=selectedAsset?await this.options.sources.reusableVersion(admission,selectedAsset,signal):undefined;
  if(reusable){
   if(pkg.task_id!==admission.task_id||!same(pkg.scope,reusable.scope)||pkg.asset_id!==reusable.asset_id||!same(assetDefinitionSchema.parse(await this.files(admission).readJson(pkg.definition,signal)),selectedAsset!.definition))throw Error("asset_readonly_publication_scope");for(const source of pkg.sources)await this.options.sources.verify(admission,source,signal);const versions=pkg.sources.map(row=>row.origin.kind==="asset-version"?row.origin.version:undefined);if(!versions.length||versions.some(row=>!same(row,reusable)))throw Error("asset_readonly_publication_scope");await this.stages(admission).retain(this.reuseKey(pkg),reuseSchema.parse({kind:"asset-readonly-version",package:pkg,version:reusable}),signal);return assetPackageSchema.parse({...pkg,derived_from:reusable,publication:reusable});
  }
  const operation=`asset_publish_${productionDigest([admission.operation_id,pkg.asset_id,pkg.id,pkg.revision]).slice(0,40)}`;
  const prior=await this.options.publications.load(operation),rawProof=await this.stages(admission).read(this.key(operation),signal),proof=rawProof===undefined?undefined:proofSchema.parse(rawProof);
  const originalIntent=proof?.intent??prior?.intent;
  if(originalIntent&&originalIntent.root_binding.root_id!==MANAGED_ASSET_ROOT_ID){
   if(!prior?.receipt||!proof||!same(proof.intent,prior.intent)||!same(proof.package,pkg))throw Error("asset_publication_requires_new_operation");
   await this.options.packages.verifyPublication(prior.receipt,signal);
   return assetPackageSchema.parse({...pkg,publication:prior.receipt.version});
  }
  const binding=await this.options.binding(admission,signal);
  assertManagedAssetBinding(binding);
  const catalog=await this.options.catalog.list(pkg.scope),revision=originalIntent?.version.revision??Math.max(0,...catalog.entries.filter(row=>row.version.asset_id===pkg.asset_id).map(row=>row.version.revision))+1,compiled=await this.compile(admission,pkg,revision,signal);
  if(!same(binding.scope,pkg.scope))throw Error("asset_publication_scope");const request={schema_version:1 as const,operation_id:operation,source_task_id:admission.task_id,source_work:{id:admission.document.id,revision:admission.document.revision,digest:productionDigest(admission.document)},manifest:compiled.manifest,target_scope:pkg.scope,expected_catalog_revision:originalIntent?.expected_catalog_revision??catalog.revision},intent=assetPublicationIntentSchema.parse({schema_version:1,operation_id:operation,publication_task_id:`task_${productionDigest(["asset-publication",operation]).slice(0,26)}`,source_task_id:admission.task_id,source_work:request.source_work,version:{...compiled.manifest.asset,digest:productionDigest(compiled.manifest)},manifest:compiled.manifest,root_binding:binding,request_digest:productionDigest(request),payload_digest:nativeAssetPayloadDigest(compiled.manifest),source_authorization_digest:admission.identity_digest,target_admission_digest:productionDigest(binding),expected_catalog_revision:request.expected_catalog_revision});
  await this.stages(admission).retain(this.key(operation),{package:pkg,intent},signal);
  const service=new AssetPublicationService({store:this.options.publications,authority:{admit:async value=>{if(!same(value,request))throw Error("asset_publication_request_changed");await this.verifyIntent(intent,signal);return intent;},revalidate:(value,active)=>this.verifyIntent(value,active)},payload:new NativeAssetPublicationPayload({artifacts:this.options.artifacts,workspaces:this.options.workspaces,clock:this.options.clock,source:{read:async(_intent,entry)=>{const bytes=compiled.payloads.get(entry.id);if(!bytes)throw Error("asset_publication_payload_missing");return new Uint8Array(bytes);}},revalidate:(value,active)=>this.verifyIntent(value,active)}),output:new ManagedAssetPublicationOutput({store:this.options.publications,artifacts:this.options.artifacts,verifyStaged:this.options.verifyStaged}),catalog:{select:(publication,expected,active)=>this.options.catalog.select(publication,compiled.manifest,expected,active)}});
  const publication=await service.publish(request,signal);return assetPackageSchema.parse({...pkg,publication:publication.version});
 }
 async verifyIntent(raw:AssetPublicationIntentV1,signal:AbortSignal=new AbortController().signal){
  const intent=assetPublicationIntentSchema.parse(raw),admission=await this.options.entry().originalAdmission(intent.source_task_id);if(!admission)throw Error("asset_publication_original_grant");await this.grant(admission,signal,false);
  const proof=proofSchema.parse(await this.stages(admission).read(this.key(intent.operation_id),signal)),binding=await this.options.binding(admission,signal);
  if(!same(proof.intent,intent)||!same(binding,intent.root_binding)||intent.source_authorization_digest!==admission.identity_digest||!same(proof.package.scope,binding.scope)||proof.package.task_id!==admission.task_id||proof.package.asset_id!==intent.version.asset_id||productionDigest(intent.manifest)!==intent.version.digest||nativeAssetPayloadDigest(intent.manifest)!==intent.payload_digest)throw Error("asset_publication_original_proof");
  // publish() seals this immutable proof only after compiling every view and evidence byte.
  // Recompiling generated media here exceeds the native publisher's two-second frame fence.
  // The original intent, current grant/root and native payload hashes remain checked on every call.
  // Reused sources still require their current, independently revocable read authority.
  if(proof.package.sources.length){const compiled=await this.compile(admission,proof.package,intent.version.revision,signal);if(!same(compiled.manifest,intent.manifest)||nativeAssetPayloadDigest(compiled.manifest)!==intent.payload_digest)throw Error("asset_publication_original_proof");}
  await this.grant(admission,signal);
 }
 async verifyPublication(admission:CreationAdmissionV2,pkg:AssetPackageV1,signal:AbortSignal){await this.grant(admission,signal,false);if(!pkg.publication)throw Error("asset_publication_original_receipt");
  if(pkg.derived_from&&same(pkg.derived_from,pkg.publication)){const proof=reuseSchema.parse(await this.stages(admission).read(this.reuseKey(pkg),signal)),{publication:_publication,derived_from:_derived,...unpublished}=pkg;if(!same(proof.package,unpublished)||!same(proof.version,pkg.publication)||!same(pkg.derived_from,pkg.publication))throw Error("asset_readonly_publication_scope");const original=await this.options.publications.findPublication(proof.version);await this.options.packages.verifyPublication(original,signal);return;}
  const publication=await this.options.publications.findPublication(pkg.publication),proof=proofSchema.parse(await this.stages(admission).read(this.key(publication.operation_id),signal)),{publication:_selected,...unpublished}=pkg;if(!same(proof.package,unpublished)||publication.source_task_id!==admission.task_id||!same(proof.intent.version,pkg.publication))throw Error("asset_publication_original_receipt");await this.options.packages.verifyPublication(publication,signal);}
}

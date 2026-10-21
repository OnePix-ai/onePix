import {artifactRefSchema,assetAdoptionReceiptSchema,resourceRefSchema,type AssetVersionManifestV1,type AssetAdoptionReceiptV1} from "@onepix/domain";
import {assetAdoptionAdmissionSchema,type AssetAdoptionAdmissionV1,type ArtifactStore} from "@onepix/application";
import type {FileAssetAdoptionStore,TaskResourceStore} from "@onepix/persistence";
import {NativeAssetAdoptionMaterializer} from "./adoption-owner.js";
import {productionDigest,productionBytesDigest} from "../short-drama/files.js";
interface Options {
 adoptions:FileAssetAdoptionStore;resources:TaskResourceStore;artifacts:ArtifactStore;
 manifest(version:AssetAdoptionReceiptV1["version"],signal:AbortSignal):Promise<AssetVersionManifestV1>;
 /** Native assembly independently checks source workspace ownership and the original producer admission. */
 authorize(original:AssetAdoptionReceiptV1,target:AssetAdoptionAdmissionV1,signal:AbortSignal):Promise<void>;
}
/** Copies a retained adopted closure. It does not read a publication root, source task, or model port. */
export class NativeAssetSnapshotAdoption {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 async adopt(sourceId:string,raw:AssetAdoptionAdmissionV1,signal:AbortSignal){
  const target=assetAdoptionAdmissionSchema.parse(raw),source=await this.options.adoptions.load(sourceId);
  if(!source?.receipt)throw Error("asset_snapshot_original_missing");const receipt=source.receipt,manifest=await this.options.manifest(receipt.version,signal);
  if(target.request_digest!==productionDigest(target.request)||target.request.id===sourceId||target.request.target_task_id===receipt.target_task_id||productionDigest(target.request.version)!==productionDigest(receipt.version)||target.source_authorization_digest!==productionDigest(receipt)||productionDigest(manifest)!==receipt.version.digest||productionDigest(target.source_root)!==productionDigest(source.admission.source_root))throw Error("asset_snapshot_original_conflict");
  const admit=async()=>{signal.throwIfAborted();if(productionDigest((await this.options.adoptions.load(sourceId))?.receipt??null)!==productionDigest(receipt))throw Error("asset_snapshot_original_changed");await this.options.authorize(receipt,target,signal);},materializer=new NativeAssetAdoptionMaterializer({resources:this.options.resources,artifacts:this.options.artifacts,revalidate:async()=>admit()});
  await admit();materializer.preflight(target,manifest.entries);const prior=await this.options.adoptions.load(target.request.id);if(prior&&productionDigest(prior.admission)!==productionDigest(target))throw Error("asset_snapshot_original_conflict");
  if(prior?.receipt){for(const entry of prior.entries)await materializer.verify(target,entry,signal);return prior.receipt;}
  const byRef=new Map(receipt.entries.map(row=>[productionDigest(row.target),row])),done=new Map<string,AssetAdoptionReceiptV1["entries"][number]>(),active=new Set<string>();await this.options.adoptions.reserve(target);
  const copy=async(entry:AssetAdoptionReceiptV1["entries"][number]):Promise<AssetAdoptionReceiptV1["entries"][number]>=>{
   const completed=done.get(entry.entry_id);if(completed)return completed;if(active.has(entry.entry_id))throw Error("asset_snapshot_reference_cycle");active.add(entry.entry_id);await admit();await materializer.verify(source.admission,entry,signal);
   const metadata=manifest.entries.find(row=>row.id===entry.entry_id);if(!metadata||metadata.digest!==entry.source_digest)throw Error("asset_snapshot_entry_changed");let bytes:Uint8Array;
   if("kind"in entry.target){const records=(await this.options.artifacts.list(receipt.target_task_id)).filter(row=>row.path.startsWith(`asset-adoptions/${receipt.id}/${entry.entry_id}.`)&&row.sha256===entry.target.digest&&row.kind===("kind"in entry.target?entry.target.kind:undefined));if(records.length!==1)throw Error("asset_snapshot_image_record");const value=await this.options.artifacts.get(receipt.target_task_id,records[0]!.path);if(!value||productionBytesDigest(value)!==entry.target.digest)throw Error("asset_snapshot_bytes_changed");bytes=value;}
   else if(metadata.metadata.kind!=="json"){const value=await this.options.resources.resolve(entry.target,signal);if(value.mediaType!==metadata.media_type||value.bytes.length!==metadata.byte_count||productionBytesDigest(value.bytes)!==entry.target.digest)throw Error("asset_snapshot_bytes_changed");bytes=value.bytes;}
   else{
    const value=await this.options.resources.resolve(entry.target,signal);if(value.mediaType!=="application/json"||value.bytes.length>1_000_000||productionBytesDigest(value.bytes)!==entry.target.digest)throw Error("asset_snapshot_bytes_changed");let nodes=0;
    const remap=async(value:unknown,depth=0):Promise<unknown>=>{if(++nodes>32768||depth>64)throw Error("asset_snapshot_json_limit");if(!value||typeof value!=="object")return value;const reference=resourceRefSchema.safeParse(value),artifact=artifactRefSchema.safeParse(value);if(reference.success||artifact.success){const original=byRef.get(productionDigest(value));if(!original)throw Error("asset_snapshot_foreign_reference");return (await copy(original)).target;}if(Array.isArray(value)){const result=[];for(const item of value)result.push(await remap(item,depth+1));return result;}const result:Record<string,unknown>={};for(const [key,item]of Object.entries(value))result[key]=await remap(item,depth+1);return result;};
    const mapped=await remap(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(value.bytes))),reference=await this.options.resources.putJson(target.request.target_task_id,mapped,signal,admit);const state=await this.options.adoptions.load(target.request.id),existing=state?.entries.find(row=>row.entry_id===entry.entry_id),result={...entry,target:reference};if(existing){if(productionDigest(existing)!==productionDigest(result))throw Error("asset_snapshot_entry_conflict");await materializer.verify(target,existing,signal);}else await this.options.adoptions.recordEntry(target.request.id,state!.entries.length,result);done.set(entry.entry_id,result);active.delete(entry.entry_id);return result;
   }
   const state=await this.options.adoptions.load(target.request.id),existing=state?.entries.find(row=>row.entry_id===entry.entry_id);let result=existing;
   if(existing)await materializer.verify(target,existing,signal);else{const reference=await materializer.write(target,metadata,bytes,signal);result={...entry,target:reference};await this.options.adoptions.recordEntry(target.request.id,state!.entries.length,result);}done.set(entry.entry_id,result!);active.delete(entry.entry_id);return result!;
  };
  for(const entry of receipt.entries)await copy(entry);await admit();const state=await this.options.adoptions.load(target.request.id);
  return this.options.adoptions.commit(target.request.id,assetAdoptionReceiptSchema.parse({...receipt,id:target.request.id,target_task_id:target.request.target_task_id,target_work:target.request.target_work,target_scope:target.request.target_scope,source_authorization_digest:target.source_authorization_digest,target_admission_digest:target.target_admission_digest,entries:state!.entries}));
 }
}

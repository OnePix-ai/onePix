import {FileAssetReferenceStore} from "./asset-reference-store.js";
import {createHash} from "node:crypto";
import {z} from "zod";
import {assetPublicationSchema,assetVersionManifestSchema,resourceScopeSchema,sameResourceScope,type AssetVersionRefV1,type AssetPublicationV1,type AssetVersionManifestV1,type ResourceScope} from "@onepix/domain";
import {assetCatalogEntrySchema,type AssetCatalogStore} from "@onepix/application";
import {canonicalAgentJson,withAgentRecordLease,writeAgentRecord} from "./agent-record-file.js";
import {readOnlyAssetRecord} from "./asset-evidence-read.js";
const namespace="asset-publications-v1",hash=(v:unknown)=>createHash("sha256").update(canonicalAgentJson(v)).digest("hex");
export const assetCatalogStateSchema=z.object({
 schema_version:z.literal(1),id:z.string(),scope:resourceScopeSchema.optional(),
 revision:z.number().int().safe().nonnegative(),entries:z.array(assetCatalogEntrySchema).max(2048)
}).strict().superRefine((state,ctx)=>{
 const scope=state.scope??state.entries[0]?.version.scope;
 if(scope&&(state.id!==`catalog:${hash(scope)}`||state.entries.some(entry=>!sameResourceScope(entry.version.scope,scope)))){
  ctx.addIssue({code:"custom",message:"asset_catalog_scope_corrupt"});
 }
});
/** A rebuildable projection; every query still requires the independent publication and scope authority. */
export class FileAssetCatalogStore implements AssetCatalogStore {
 readonly root:string;
 constructor(root:string){this.root=root;}
 async list(scope:ResourceScope){const id=`catalog:${hash(scope)}`,state=await readOnlyAssetRecord(this.root,namespace,id,v=>assetCatalogStateSchema.parse(v),v=>v.id);return state??{revision:0,entries:[]};}
 async hasRecordedScope(scope: ResourceScope): Promise<boolean> {
  const { revision, entries } = await this.list(scope);
  return revision > 0 || entries.length > 0;
 }
 async removeAsset(version:AssetVersionRefV1,signal:AbortSignal){
  const scope=version.scope,id=`catalog:${hash(scope)}`;await withAgentRecordLease(this.root,namespace,id,async()=>{signal.throwIfAborted();if(!await new FileAssetReferenceStore(this.root).deletion(version))throw Error("asset_deletion_fence_required");const before=await this.list(scope),entries=before.entries.filter(r=>r.version.asset_id!==version.asset_id);if(entries.length!==before.entries.length)await writeAgentRecord(this.root,namespace,id,assetCatalogStateSchema.parse({schema_version:1,id,scope,revision:before.revision+1,entries}));});
 }
 async rebuild(scope:ResourceScope,rows:readonly {publication:AssetPublicationV1;manifest:AssetVersionManifestV1}[],signal:AbortSignal){
  const id=`catalog:${hash(scope)}`;
  await withAgentRecordLease(this.root,namespace,id,async()=>{
   const before=await this.list(scope),entries=[...before.entries];
   const projected=new Set(entries.map(entry=>hash(entry.version))),references=new FileAssetReferenceStore(this.root);
   for(const {publication:raw,manifest:rawManifest}of rows){
    signal.throwIfAborted();const publication=assetPublicationSchema.parse(raw),manifest=assetVersionManifestSchema.parse(rawManifest);
    if(!sameResourceScope(scope,publication.version.scope)||hash(manifest)!==publication.version.digest)throw Error("asset_catalog_manifest_mismatch");
    const key=hash(publication.version);
    if(projected.has(key)||await references.deletion(publication.version))continue;
    projected.add(key);
    entries.push(assetCatalogEntrySchema.parse({version:publication.version,name:manifest.name,kind:manifest.content.kind,view_ids:manifest.content.kind==="subject"?manifest.content.view_entry_ids:[],publication_operation_id:publication.operation_id,media:manifest.entries.map(entry=>({kind:entry.metadata.kind,media_type:entry.media_type,byte_count:entry.byte_count})),selected:false}));
   }
   if(entries.length!==before.entries.length)await writeAgentRecord(this.root,namespace,id,assetCatalogStateSchema.parse({schema_version:1,id,scope,revision:before.revision,entries}));
  });
 }
 async select(raw:AssetPublicationV1,rawManifest:AssetVersionManifestV1,expectedRevision:number,signal:AbortSignal,expectedHead?:AssetVersionRefV1):Promise<void>{
  const publication=assetPublicationSchema.parse(raw),manifest=assetVersionManifestSchema.parse(rawManifest);
  if(hash(manifest)!==publication.version.digest||!sameResourceScope(manifest.asset.scope,publication.version.scope)||manifest.asset.asset_id!==publication.version.asset_id||manifest.asset.revision!==publication.version.revision)throw Error("asset_catalog_manifest_mismatch");
  const id=`catalog:${hash(publication.version.scope)}`;
  await withAgentRecordLease(this.root,namespace,id,async()=>{
   signal.throwIfAborted();await new FileAssetReferenceStore(this.root).assertAvailable(publication.version);const before=await this.list(publication.version.scope);
   if(before.entries.some(entry=>hash(entry.version)===hash(publication.version)&&entry.selected))return;
   if(expectedHead&&!before.entries.some(entry=>entry.selected&&hash(entry.version)===hash(expectedHead)))throw Error("asset_catalog_head_conflict");
   if(before.revision!==expectedRevision)throw Error("asset_catalog_revision_conflict");
   const row=assetCatalogEntrySchema.parse({version:publication.version,name:manifest.name,kind:manifest.content.kind,view_ids:manifest.content.kind==="subject"?manifest.content.view_entry_ids:[],publication_operation_id:publication.operation_id,media:manifest.entries.map(entry=>({kind:entry.metadata.kind,media_type:entry.media_type,byte_count:entry.byte_count})),selected:true});
   const entries=before.entries.filter(entry=>hash(entry.version)!==hash(row.version)).map(entry=>entry.version.asset_id===row.version.asset_id?{...entry,selected:false}:entry);entries.push(row);
   await writeAgentRecord(this.root,namespace,id,assetCatalogStateSchema.parse({schema_version:1,id,scope:publication.version.scope,revision:before.revision+1,entries}));
  });
 }
}

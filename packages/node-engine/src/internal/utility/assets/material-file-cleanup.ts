import {canonicalCreationValue as importCanonical} from "@onepix/application";
import {constants} from "node:fs";
import {open} from "node:fs/promises";
import {join} from "node:path";
import type {ArtifactStore} from "@onepix/application";
import type {AssetPublicationV1,AssetVersionManifestV1,ResourceScope,NativeFileIdentity} from "@onepix/domain";
import {FileMaterialManagementStore,materialDeletionPlanSchema,materialSourceOwnerId,type MaterialDeletionPlanV1} from "@onepix/persistence";
import type {NativeSourceClient} from "../../native-fs-guard/source-client.js";
import type {NativeWorkspaceClient} from "../../native-fs-guard/workspace-client.js";
import {productionDigest,productionBytesDigest} from "../short-drama/files.js";
interface Options {tasksRoot:string;artifacts:ArtifactStore;store:FileMaterialManagementStore;source:Pick<NativeSourceClient,"root"|"withFile">;native:Pick<NativeWorkspaceClient,"removeOwnedFiles">;binding(version:AssetPublicationV1["version"]):Promise<AssetPublicationV1["root_binding"]>;locate(scope:ResourceScope):Promise<{path:string;identity:NativeFileIdentity;revision:number}>;}
/** Deletes only native identity-bound files belonging to retained independent asset closures. */
export class NativeMaterialFileCleanup {
 constructor(readonly options:Options){}
 async prepare(rows:readonly {publication:AssetPublicationV1;manifest:AssetVersionManifestV1}[],signal:AbortSignal):Promise<MaterialDeletionPlanV1>{
  const artifactIdentity=await this.options.source.root(this.options.tasksRoot),files:MaterialDeletionPlanV1["files"]=[],seen=new Set<string>();
  const observe=async(root:"workspace"|"artifacts",path:string,sha256:string,byte_count:number,location:{path:string;identity:NativeFileIdentity})=>{
   const key=`${root}:${path}`;if(seen.has(key))return;seen.add(key);const original=await open(join(location.path,path),constants.O_RDONLY|(constants.O_NOFOLLOW??0));try{await this.options.source.withFile({root:location.path,rootIdentity:location.identity,relativePath:path,original,maxBytes:byte_count,signal},async reader=>{if(reader.sha256!==sha256||reader.size!==byte_count)throw Error("material_cleanup_source_changed");files.push({root,path,identity:reader.identity,sha256,byte_count});});}finally{await original.close();}
  };
  for(const row of rows){
   const location=await this.options.locate(row.publication.version.scope),binding=await this.options.binding(row.publication.version);if(location.identity!==binding.identity||location.revision!==binding.revision)throw Error("material_cleanup_root_changed");
   const staging=await this.options.artifacts.list(row.publication.publication_task_id),manifestRecord=staging.find(r=>r.path==="asset-manifest.v1.json")??(()=>{const bytes=new TextEncoder().encode(importCanonical(row.manifest)+"\n");return{path:"asset-manifest.v1.json",sha256:productionBytesDigest(bytes),size:bytes.length};})();
   const allowed=new Map([...row.manifest.entries.map(e=>[e.path,{digest:e.digest,size:e.byte_count}] as const),[manifestRecord.path,{digest:manifestRecord.sha256,size:manifestRecord.size}]]);
   for(const [path,proof]of allowed){await observe("workspace",`onepix-output/${row.publication.publication_task_id}/media/${row.publication.publication_task_id}/${path}`,proof.digest,proof.size,location);const stored=staging.find(r=>r.path===path);if(stored){if(stored.sha256!==proof.digest||stored.size!==proof.size)throw Error("material_cleanup_staging_changed");await observe("artifacts",`${stored.task_id}/${stored.path}`,stored.sha256,stored.size,{path:this.options.tasksRoot,identity:artifactIdentity});}}
   if(row.publication.operation_id.startsWith("material_publication_")){
    const id=row.publication.operation_id.replace("material_publication_","material_operation_"),owner=await this.options.store.operation(id);if(!owner?.intent||productionDigest(owner.intent.version)!==productionDigest(row.publication.version))throw Error("material_cleanup_original_missing");
    // Each dialog snapshot is bound to one original operation, and no runtime task owns this ID.
    for(const record of await this.options.artifacts.list(materialSourceOwnerId(id)))await observe("artifacts",`${record.task_id}/${record.path}`,record.sha256,record.size,{path:this.options.tasksRoot,identity:artifactIdentity});
   }
  }
  return materialDeletionPlanSchema.parse({artifact_root_identity:artifactIdentity,source_operations:rows.filter(row=>row.publication.operation_id.startsWith("material_publication_")).map(row=>row.publication.operation_id.replace("material_publication_","material_operation_")),files});
 }
 async remove(plan:MaterialDeletionPlanV1,scope:ResourceScope,operationId:string,signal:AbortSignal,check:()=>Promise<void>){
  const workspace=await this.options.locate(scope),artifactIdentity=await this.options.source.root(this.options.tasksRoot);if(artifactIdentity!==plan.artifact_root_identity)throw Error("material_cleanup_root_changed");
  for(const kind of ["workspace","artifacts"] as const){const rows=plan.files.filter(f=>f.root===kind),root=kind==="workspace"?workspace:{path:this.options.tasksRoot,identity:artifactIdentity};for(let offset=0;offset<rows.length;offset+=128){await check();await this.options.native.removeOwnedFiles({project_root:root.path,root_identity:root.identity,lease_id:`material-cleanup-${productionDigest([scope,kind]).slice(0,32)}`,operation_id:productionDigest([operationId,kind,offset]),files:rows.slice(offset,offset+128).map(({root:_root,...file})=>file)},signal);}}
 }
}

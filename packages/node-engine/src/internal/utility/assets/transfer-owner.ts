import {createHash} from "node:crypto";
import {constants} from "node:fs";
import {open,readdir} from "node:fs/promises";
import {join} from "node:path";
import {assetTransferManifestSchema,assetEntrySchema,type AssetVersionEntryV1,type NativeFileIdentity} from "@onepix/domain";
import {workspaceRelativePathSchema} from "@onepix/agent-contracts";
import {assetMediaKindForMime,validateAssetClosure,type AssetEntryObservationV1} from "@onepix/application";
import type {NativeSourceClient,NativeSourceReader} from "../../native-fs-guard/source-client.js";
interface Admission {readonly root:string;readonly root_identity:NativeFileIdentity;readonly path:string;verify():Promise<void>;}
/** Admits only an original Workspace directory snapshot. Directory and each file are verified by the native source owner. */
export class NativeAssetTransferSource {
 constructor(private readonly options:{source:Pick<NativeSourceClient,"withFile"|"openMetadata">;admit(snapshotId:string,signal:AbortSignal):Promise<Admission>}){}
 private async file<T>(admission:Admission,path:string,maximum:number,signal:AbortSignal,consume:(reader:NativeSourceReader)=>Promise<T>){
  const relativePath=`${workspaceRelativePathSchema.parse(admission.path)}/${path}`;workspaceRelativePathSchema.parse(relativePath);
  await admission.verify();signal.throwIfAborted();const handle=await open(join(admission.root,relativePath),constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try{const result=await this.options.source.withFile({root:admission.root,rootIdentity:admission.root_identity,relativePath,original:handle,maxBytes:maximum,signal},consume);await admission.verify();return result;}finally{await handle.close();}
 }
 private async bytes(reader:NativeSourceReader,maximum:number){if(reader.size>maximum)throw Error("asset_stream_required");const result=new Uint8Array(reader.size);let position=0;while(position<result.length){const {bytesRead}=await reader.read(result,position,Math.min(262144,result.length-position),position);if(!bytesRead)throw Error("asset_transfer_truncated");position+=bytesRead;}return result;}
 async open(snapshotId:string,signal:AbortSignal){
  const admission=await this.options.admit(snapshotId,signal);
  const header=await this.file(admission,"asset-transfer.v1.json",1_000_000,signal,reader=>this.bytes(reader,1_000_000));
  const transfer=assetTransferManifestSchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(header)));
  const expected=new Map(transfer.manifest.entries.map(entry=>[entry.path,entry])),found=new Set<string>();let count=0;
  const walk=async(path:string,depth:number):Promise<void>=>{
   if(depth>32)throw Error("asset_transfer_depth_limit");await admission.verify();
   const relativePath=path?`${admission.path}/${path}`:admission.path;
   const directory=await open(join(admission.root,relativePath),constants.O_RDONLY|(constants.O_DIRECTORY??0)|(constants.O_NOFOLLOW??0));
   try{
    const metadata=await this.options.source.openMetadata({root:admission.root,rootIdentity:admission.root_identity,relativePath,original:directory,kind:"directory",signal});
    try{for(const item of await readdir(join(admission.root,relativePath),{withFileTypes:true})){
     if(++count>512)throw Error("asset_transfer_file_limit");const name=path?`${path}/${item.name}`:item.name;workspaceRelativePathSchema.parse(name);
     if(item.isSymbolicLink()||!item.isDirectory()&&!item.isFile())throw Error("asset_transfer_link_rejected");
     await metadata.entry(item.name,item.isDirectory()?"directory":"file");
     if(item.isDirectory())await walk(name,depth+1);
     else if(name!=="asset-transfer.v1.json") {if(!expected.has(name))throw Error("asset_transfer_undeclared_file");found.add(name);}
    }await metadata.verify();}finally{await metadata.close();}
   }finally{await directory.close();}
  };await walk("",0);
  if(found.size!==expected.size)throw Error("asset_transfer_incomplete");
  const observations:(AssetEntryObservationV1&{kind:"file"})[]=[];
  for(const entry of transfer.manifest.entries)observations.push(await this.file(admission,entry.path,entry.byte_count,signal,async reader=>({id:entry.id,path:entry.path,media_type:entry.media_type,byte_count:reader.size,digest:reader.sha256,kind:"file" as const})));
  validateAssetClosure(transfer.manifest,observations.map(({id,path,digest,byte_count,media_type})=>({id,path,digest,byte_count,media_type})));await admission.verify();return{transfer,observations};
 }
 async withEntry<T>(snapshotId:string,raw:AssetVersionEntryV1,operation:(reader:NativeSourceReader)=>Promise<T>,signal:AbortSignal){
  const entry=assetEntrySchema.parse(raw),snapshot=await this.open(snapshotId,signal),declared=snapshot.transfer.manifest.entries.find(row=>row.id===entry.id);
  if(!declared||declared.path!==entry.path||declared.digest!==entry.digest||declared.byte_count!==entry.byte_count)throw Error("asset_transfer_entry_changed");
  const admission=await this.options.admit(snapshotId,signal);
  return this.file(admission,entry.path,entry.byte_count,signal,reader=>{if(reader.sha256!==entry.digest||reader.size!==entry.byte_count)throw Error("asset_transfer_bytes_changed");return operation(reader);});
 }
 async read(snapshotId:string,raw:AssetVersionEntryV1,signal:AbortSignal){
  const entry=assetEntrySchema.parse(raw),snapshot=await this.open(snapshotId,signal),declared=snapshot.transfer.manifest.entries.find(row=>row.id===entry.id);
  if(!declared||declared.path!==entry.path||declared.digest!==entry.digest||declared.byte_count!==entry.byte_count)throw Error("asset_transfer_entry_changed");
  const admission=await this.options.admit(snapshotId,signal);
  return this.file(admission,entry.path,entry.byte_count,signal,reader=>{if(reader.sha256!==entry.digest||reader.size!==entry.byte_count)throw Error("asset_transfer_bytes_changed");return this.bytes(reader,16*1024*1024);});
 }
}

/** Every output effect is an original authorized Workspace command; no destination path enters model contracts. */
export class WorkspaceAssetTransferSink {
 constructor(private readonly options:{resources:import("@onepix/persistence").TaskResourceStore;admit(destinationId:string,signal:AbortSignal):Promise<{
  task_id:string;root_id:string;path:string;verify():Promise<void>;execute(command:import("@onepix/agent-contracts").WorkspaceCommandV1,signal:AbortSignal):Promise<unknown>;
 }>}){}
 async write(request:import("@onepix/application").AssetExportRequestV1,transfer:import("@onepix/domain").AssetTransferManifestV1,read:(entry:AssetVersionEntryV1,signal:AbortSignal)=>Promise<Uint8Array>,signal:AbortSignal,withStream?:<T>(entry:AssetVersionEntryV1,operation:(source:import("@onepix/application").ProductionMediaReaderV1&{size:number;sha256:string})=>Promise<T>,signal:AbortSignal)=>Promise<T>){
  const destination=await this.options.admit(request.destination_id,signal),path=workspaceRelativePathSchema.parse(destination.path);
  const directories=new Set<string>();
  const ensure=async(relative:string)=>{if(directories.has(relative))return;await destination.verify();await destination.execute({schema_version:1,root_id:destination.root_id,operation:"mkdir",path:relative},signal);directories.add(relative);};
  await ensure(path);
  const exportResource=async(name:string,resource:import("@onepix/domain").ResourceRef)=>{
   const target=`${path}/${name}`;workspaceRelativePathSchema.parse(target);
   const segments=name.split("/");let parent=path;for(const part of segments.slice(0,-1)){parent+=`/${part}`;await ensure(parent);}
   await destination.verify();await destination.execute({schema_version:1,root_id:destination.root_id,operation:"export",path:target,resource},signal);
  };
  // Write the portable header last; an interrupted directory cannot look complete.
  for(const entry of transfer.manifest.entries){
   const kind=assetMediaKindForMime(entry.media_type);if(kind==="package")throw Error("asset_media_route_unavailable");
   const input={task_id:destination.task_id,kind,media_type:entry.media_type,byte_count:entry.byte_count,expected_digest:entry.digest,display_name:entry.path.split("/").at(-1)!,purpose:"export" as const,admit:destination.verify};
   let resource:import("@onepix/domain").ResourceRef;
   if(withStream)resource=await withStream(entry,source=>this.options.resources.importProductionMedia({...input,source},signal),signal);
   else {const bytes=await read(entry,signal);if(bytes.byteLength!==entry.byte_count||createHash("sha256").update(bytes).digest("hex")!==entry.digest)throw Error("asset_transfer_bytes_changed");resource=await this.options.resources.putProductionBytes({...input,bytes},signal);}
   if(resource.digest!==entry.digest)throw Error("asset_transfer_bytes_changed");await exportResource(entry.path,resource);
  }
  const header=await this.options.resources.putJson(destination.task_id,transfer,signal,destination.verify);
  await exportResource("asset-transfer.v1.json",header);
 }
}

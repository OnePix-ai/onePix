import {constants} from "node:fs";
import {open,realpath,type FileHandle} from "node:fs/promises";
import {basename,dirname,extname,join} from "node:path";
import {createHash} from "node:crypto";
import {materialFileRequestSchema,materialFileValueSchema,type MaterialFileRequest,type MaterialFileValue} from "@onepix/contracts";
import {sameResourceScope,type AssetVersionEntryV1,type ResourceScope} from "@onepix/domain";
import {canonicalCreationValue,type ArtifactStore} from "@onepix/application";
import {FileMaterialManagementStore,FileAssetPublicationStore,materialSourceOwnerId} from "@onepix/persistence";
import type {NativeSourceClient,NativeSourceReader} from "../native-fs-guard/source-client.js";
import type {ManagedAssetStorage} from "../shared/managed-asset-storage.js";
import type {ProjectPreviewProtocol,ProjectPreviewMediaType} from "./project-preview-protocol.js";
const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const formats:Record<string,{type:string;kind:string;limit:number}>={".png":{type:"image/png",kind:"image",limit:16<<20},".jpg":{type:"image/jpeg",kind:"image",limit:16<<20},".jpeg":{type:"image/jpeg",kind:"image",limit:16<<20},".webp":{type:"image/webp",kind:"image",limit:16<<20},".mp3":{type:"audio/mpeg",kind:"audio",limit:64<<20},".wav":{type:"audio/wav",kind:"audio",limit:64<<20},".m4a":{type:"audio/mp4",kind:"audio",limit:64<<20},".mp4":{type:"video/mp4",kind:"video",limit:512<<20},".txt":{type:"text/plain",kind:"document",limit:20<<20},".md":{type:"text/plain",kind:"document",limit:20<<20},".pdf":{type:"application/pdf",kind:"document",limit:20<<20},".docx":{type:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",kind:"document",limit:20<<20}};
interface Options {
 root:string;
 artifacts:ArtifactStore;
 native:Pick<NativeSourceClient,"root"|"withFile">;
 storage:Pick<ManagedAssetStorage,"binding"|"locate">;
 authorizeScope(scope:ResourceScope):Promise<void>;
 picker:{
  reselectOnReplay?:boolean;
  showOpenDialog(options:{properties:["openFile"];filters:{name:string;extensions:string[]}[]}):Promise<{
   canceled:boolean;filePaths:string[];verify?:(handle:FileHandle)=>Promise<void>
  }>;
 };
 clock:{now():Date};
 preview:ProjectPreviewProtocol|undefined;
 shell:{openPath(path:string):Promise<string>};
}
/** File dialog, native source custody and exact immutable publication refs are the only path inputs. */
export class MaterialFileHost {
 readonly store:FileMaterialManagementStore;readonly publications:FileAssetPublicationStore;
 constructor(readonly options:Options){this.store=new FileMaterialManagementStore(options.root);this.publications=new FileAssetPublicationStore(options.root);}
 async execute(raw:MaterialFileRequest,signal?:AbortSignal):Promise<MaterialFileValue>{
  signal?.throwIfAborted();
  const request=materialFileRequestSchema.parse(raw);
  if(request.kind==="list_scopes")return{kind:"scopes",project_ids:[...await this.publications.listCatalogProjectIds()]};
  await this.options.authorizeScope(request.scope);
  if(request.kind==="pick_import"){
   const binding=await this.options.storage.binding(request.scope);
   const handle=`material_import_${hash(request.operation_id).slice(0,32)}`,prior=await this.store.imported(handle),view=(value:NonNullable<typeof prior>)=>materialFileValueSchema.parse({kind:"picked",handle:value.id,name:value.display_name,media_type:value.media_type,byte_count:value.record.size});
   if(prior){
    if(canonicalCreationValue(prior.root_binding)!==canonicalCreationValue(binding))throw Error("material_import_scope_mismatch");
    if(!this.options.picker.reselectOnReplay)return view(prior);
   }
   const selected=await this.options.picker.showOpenDialog({properties:["openFile"],filters:[{name:"Material",extensions:Object.keys(formats).map(e=>e.slice(1))}]});if(selected.canceled||selected.filePaths.length!==1)return{kind:"cancelled"};
   const path=await realpath(selected.filePaths[0]!),format=formats[extname(path).toLowerCase()];if(!format)throw Error("material_import_unsupported");
   const directory=dirname(path),nativeRoot=await this.options.native.root(directory),original=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
   try{
    await selected.verify?.(original);
    return await this.options.native.withFile({root:directory,rootIdentity:nativeRoot,relativePath:basename(path),original,maxBytes:format.limit,...(signal?{signal}:{})},async reader=>{
     if(!reader.size)throw Error("material_import_empty");
     const check=async()=>{
      signal?.throwIfAborted();
      await this.options.authorizeScope(request.scope);
      const fresh=await this.options.storage.binding(request.scope);
      if(canonicalCreationValue(fresh)!==canonicalCreationValue(binding))throw Error("material_import_root_changed");
      await selected.verify?.(original);
      await reader.verify();
     };
     if(prior){
      if(prior.display_name!==basename(path).slice(0,256)||prior.media_type!==format.type||
       prior.record.sha256!==reader.sha256||prior.record.size!==reader.size)throw Error("material_import_conflict");
      await check();
      return view(prior);
     }
     if(format.kind==="document"){
      const bytes=new Uint8Array(reader.size);let offset=0;while(offset<bytes.length){const {bytesRead}=await reader.read(bytes,offset,Math.min(65536,bytes.length-offset),offset);if(!bytesRead)throw Error("material_import_truncated");offset+=bytesRead;}
      if(format.type==="text/plain"){const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);if(text.includes("\0"))throw Error("material_import_invalid_text");}
      else if(format.type==="application/pdf"?Buffer.from(bytes.subarray(0,5)).toString()!=="%PDF-":bytes[0]!==0x50||bytes[1]!==0x4b||bytes[2]!==3||bytes[3]!==4)throw Error("material_import_invalid_document");
     }
     const artifacts=this.options.artifacts;if(!artifacts.putStream)throw Error("material_stream_required");
     async function* chunks(){let offset=0;while(offset<reader.size){const bytes=new Uint8Array(Math.min(65536,reader.size-offset));const {bytesRead}=await reader.read(bytes,0,bytes.length,offset);if(!bytesRead)throw Error("material_import_truncated");offset+=bytesRead;yield bytes.subarray(0,bytesRead);}await reader.verify();}
     const record=await artifacts.putStream({task_id:materialSourceOwnerId(request.operation_id),path:`source${extname(path).toLowerCase()}`,kind:format.kind,size:reader.size,sha256:reader.sha256,chunks:chunks(),admit:check});
     const captured=await this.store.capture({schema_version:1,id:handle,operation_id:request.operation_id,scope:request.scope,root_binding:binding,record,media_type:format.type as import("@onepix/persistence").MaterialImportRecordV1["media_type"],display_name:basename(path).slice(0,256),created_at:this.options.clock.now().toISOString()},check);return view(captured);
    });
   }finally{await original.close();}
  }
  const file=await this.publishedFile(request,signal);
  if(!file)return{kind:"none"};
  const {entry,locate,location}=file;
  return file.withFile<MaterialFileValue>(async(reader,original)=>{
   if(request.kind==="preview"){
    if(!this.options.preview)throw Error("material_preview_unavailable");
    const preview=await this.options.preview.grantMaterial({
     native_identity:reader.identity,digest:reader.sha256,identity:await original.stat(),media_type:entry.media_type as ProjectPreviewMediaType,
     node_id:`project_node_${hash(JSON.stringify(request.version)+entry.id).slice(0,26)}`,scope:request.scope,size:reader.size
    },locate);
    return{kind:"preview",preview};
   }
   await reader.verify();
   if(canonicalCreationValue(await locate())!==canonicalCreationValue(location))throw Error("material_root_changed");
   const target=join(location.path,request.kind==="open_folder"?location.directory:location.relativePath);
   if(await this.options.shell.openPath(target))throw Error("material_open_failed");
   return{kind:"opened"};
  });
 }
 /** Node consumers read the exact publication authorized for Desktop open or preview. */
 async withPublishedFile<T>(
  raw:Extract<MaterialFileRequest,{kind:"preview"|"open_file"}>,
  read:(entry:AssetVersionEntryV1,source:Pick<NativeSourceReader,"read">)=>Promise<T>,
  signal?:AbortSignal,
 ):Promise<T|{kind:"none"}>{
  signal?.throwIfAborted();
  const request=materialFileRequestSchema.parse(raw);
  if(request.kind!=="preview"&&request.kind!=="open_file")throw Error("material_preview_unavailable");
  await this.options.authorizeScope(request.scope);
  const file=await this.publishedFile(request,signal);
  if(!file)return{kind:"none"};
  return file.withFile(async reader=>{
   const result=await read(file.entry,reader);
   if(canonicalCreationValue(await file.locate())!==canonicalCreationValue(file.location))throw Error("material_root_changed");
   return result;
  });
 }
 private async publishedFile(request:Extract<MaterialFileRequest,{version:unknown}>,signal?:AbortSignal){
  if(!sameResourceScope(request.version.scope,request.scope))throw Error("material_scope_denied");
  const publication=await this.publications.findPublication(request.version);
  const state=await this.publications.load(publication.operation_id);
  if(!state?.receipt)throw Error("material_publication_missing");
  const manifest=state.intent.manifest;
  const entryId=("entry_id"in request?request.entry_id:undefined)
   ??(manifest.content.kind==="media"?manifest.content.entry_id:manifest.content.view_entry_ids[0]);
  const entry=manifest.entries.find(candidate=>candidate.id===entryId);
  if(!entry)throw Error("material_entry_missing");
  if(request.kind==="preview"&&!(entry.media_type.startsWith("image/")||entry.media_type.startsWith("audio/")||entry.media_type==="video/mp4"))return;
  const locate=async()=>{
   await this.options.authorizeScope(request.scope);
   const root=await this.options.storage.locate(publication,signal);
   const directory=root.relativePrefix;
   return {path:root.path,identity:root.identity,revision:root.revision,directory,relativePath:`${directory}/${entry.path}`};
  };
  const location=await locate();
  const withFile=async<T>(consume:(reader:NativeSourceReader,original:FileHandle)=>Promise<T>)=>{
   const original=await open(join(location.path,location.relativePath),constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));try{
    return await this.options.native.withFile({root:location.path,rootIdentity:location.identity,relativePath:location.relativePath,original,maxBytes:entry.byte_count,...(signal?{signal}:{})},async reader=>{
     if(reader.sha256!==entry.digest||reader.size!==entry.byte_count)throw Error("material_package_changed");
     return consume(reader,original);
    });
   }finally{await original.close();}
  };
  return{entry,location,locate,withFile};
 }
}

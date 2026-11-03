import {constants} from "node:fs";
import {open,realpath} from "node:fs/promises";
import {basename,dirname,extname,join} from "node:path";
import {createHash} from "node:crypto";
import {materialFileRequestSchema,materialFileValueSchema,type MaterialFileRequest,type MaterialFileValue} from "@onepix/contracts";
import {sameResourceScope} from "@onepix/domain";
import type {ArtifactStore} from "@onepix/application";
import {FileMaterialManagementStore,FileAssetPublicationStore,materialSourceOwnerId} from "@onepix/persistence";
import type {NativeSourceClient} from "../native-fs-guard/source-client.js";
import type {ProjectFileService} from "./project-file-service.js";
import type {ProjectPreviewProtocol,ProjectPreviewMediaType} from "./project-preview-protocol.js";
const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const formats:Record<string,{type:string;kind:string;limit:number}>={".png":{type:"image/png",kind:"image",limit:16<<20},".jpg":{type:"image/jpeg",kind:"image",limit:16<<20},".jpeg":{type:"image/jpeg",kind:"image",limit:16<<20},".webp":{type:"image/webp",kind:"image",limit:16<<20},".mp3":{type:"audio/mpeg",kind:"audio",limit:64<<20},".wav":{type:"audio/wav",kind:"audio",limit:64<<20},".m4a":{type:"audio/mp4",kind:"audio",limit:64<<20},".mp4":{type:"video/mp4",kind:"video",limit:512<<20},".txt":{type:"text/plain",kind:"document",limit:20<<20},".md":{type:"text/plain",kind:"document",limit:20<<20},".pdf":{type:"application/pdf",kind:"document",limit:20<<20},".docx":{type:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",kind:"document",limit:20<<20}};
interface Options {root:string;artifacts:ArtifactStore;native:Pick<NativeSourceClient,"root"|"withFile">;files:Pick<ProjectFileService,"workspaceRoot">;picker:{showOpenDialog(options:{properties:["openFile"];filters:{name:string;extensions:string[]}[]}):Promise<{canceled:boolean;filePaths:string[]}>};clock:{now():Date};preview:ProjectPreviewProtocol|undefined;shell:{openPath(path:string):Promise<string>};}
/** File dialog, native source custody and exact immutable publication refs are the only path inputs. */
export class MaterialFileHost {
 readonly store:FileMaterialManagementStore;readonly publications:FileAssetPublicationStore;
 constructor(readonly options:Options){this.store=new FileMaterialManagementStore(options.root);this.publications=new FileAssetPublicationStore(options.root);}
 async execute(raw:MaterialFileRequest):Promise<MaterialFileValue>{
  const request=materialFileRequestSchema.parse(raw),root=await this.options.files.workspaceRoot(request.scope),binding={scope:request.scope,root_id:request.scope.kind==="global"?"root_global":`root_${request.scope.project_id}`,identity:root.root_identity,revision:root.revision};
  if(request.kind==="pick_import"){
   const handle=`material_import_${hash(request.operation_id).slice(0,32)}`,prior=await this.store.imported(handle),view=(value:NonNullable<typeof prior>)=>materialFileValueSchema.parse({kind:"picked",handle:value.id,name:value.display_name,media_type:value.media_type,byte_count:value.record.size});
   if(prior){if(JSON.stringify(prior.root_binding)!==JSON.stringify(binding))throw Error("material_import_scope_mismatch");return view(prior);}
   const selected=await this.options.picker.showOpenDialog({properties:["openFile"],filters:[{name:"Material",extensions:Object.keys(formats).map(e=>e.slice(1))}]});if(selected.canceled||selected.filePaths.length!==1)return{kind:"cancelled"};
   const path=await realpath(selected.filePaths[0]!),format=formats[extname(path).toLowerCase()];if(!format)throw Error("material_import_unsupported");
   const directory=dirname(path),nativeRoot=await this.options.native.root(directory),original=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
   try{
    return await this.options.native.withFile({root:directory,rootIdentity:nativeRoot,relativePath:basename(path),original,maxBytes:format.limit},async reader=>{
     if(!reader.size)throw Error("material_import_empty");
     if(format.kind==="document"){
      const bytes=new Uint8Array(reader.size);let offset=0;while(offset<bytes.length){const {bytesRead}=await reader.read(bytes,offset,Math.min(65536,bytes.length-offset),offset);if(!bytesRead)throw Error("material_import_truncated");offset+=bytesRead;}
      if(format.type==="text/plain"){const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);if(text.includes("\0"))throw Error("material_import_invalid_text");}
      else if(format.type==="application/pdf"?Buffer.from(bytes.subarray(0,5)).toString()!=="%PDF-":bytes[0]!==0x50||bytes[1]!==0x4b||bytes[2]!==3||bytes[3]!==4)throw Error("material_import_invalid_document");
     }
     const artifacts=this.options.artifacts;if(!artifacts.putStream)throw Error("material_stream_required");
     async function* chunks(){let offset=0;while(offset<reader.size){const bytes=new Uint8Array(Math.min(65536,reader.size-offset));const {bytesRead}=await reader.read(bytes,0,bytes.length,offset);if(!bytesRead)throw Error("material_import_truncated");offset+=bytesRead;yield bytes.subarray(0,bytesRead);}await reader.verify();}
     const check=async()=>{const fresh=await this.options.files.workspaceRoot(request.scope);if(fresh.root_identity!==root.root_identity||fresh.revision!==root.revision)throw Error("material_import_root_changed");await reader.verify();};
     const record=await artifacts.putStream({task_id:materialSourceOwnerId(request.operation_id),path:`source${extname(path).toLowerCase()}`,kind:format.kind,size:reader.size,sha256:reader.sha256,chunks:chunks(),admit:check});
     const captured=await this.store.capture({schema_version:1,id:handle,operation_id:request.operation_id,scope:request.scope,root_binding:binding,record,media_type:format.type as import("@onepix/persistence").MaterialImportRecordV1["media_type"],display_name:basename(path).slice(0,256),created_at:this.options.clock.now().toISOString()},check);return view(captured);
    });
   }finally{await original.close();}
  }
  if(!request.version){if(request.kind!=="open_folder")throw Error("material_version_required");if(await this.options.shell.openPath(root.canonical))throw Error("material_open_failed");return{kind:"opened"};}
  if(!sameResourceScope(request.version.scope,request.scope))throw Error("material_scope_denied");
  const publication=await this.publications.findPublication(request.version),location=await this.publications.loadLocation(request.version);if(location.binding.identity!==root.root_identity||location.binding.revision!==root.revision)throw Error("material_root_unbound");
  const state=await this.publications.load(publication.operation_id);if(!state?.receipt)throw Error("material_publication_missing");
  const manifest=state.intent.manifest,entry=manifest.entries.find(e=>e.id===("entry_id"in request?request.entry_id:undefined))??manifest.entries.find(e=>manifest.content.kind==="media"?e.id===manifest.content.entry_id:e.id===manifest.content.view_entry_ids[0]);if(!entry)throw Error("material_entry_missing");
  const directory=`onepix-output/${publication.publication_task_id}/media/${publication.publication_task_id}`,relative=`${directory}/${entry.path}`;
  if(request.kind==="preview"&&!(entry.media_type.startsWith("image/")||entry.media_type.startsWith("audio/")||entry.media_type==="video/mp4"))return{kind:"none"};
  const original=await open(join(root.canonical,relative),constants.O_RDONLY|(constants.O_NOFOLLOW??0));try{
   return await this.options.native.withFile({root:root.canonical,rootIdentity:root.root_identity,relativePath:relative,original,maxBytes:entry.byte_count},async reader=>{
    if(reader.sha256!==entry.digest||reader.size!==entry.byte_count)throw Error("material_package_changed");
    if(request.kind==="preview"){
     if(!this.options.preview)throw Error("material_preview_unavailable");const metadata=await original.stat();const preview=await this.options.preview.grant({native_identity:reader.identity,digest:reader.sha256,identity:metadata,media_type:entry.media_type as ProjectPreviewMediaType,node_id:`project_node_${hash(JSON.stringify(request.version)+entry.id).slice(0,26)}`,relative_path:relative,scope:request.scope,scope_revision:root.revision,size:reader.size});return{kind:"preview",preview};
    }
    await reader.verify();const fresh=await this.options.files.workspaceRoot(request.scope);if(fresh.root_identity!==root.root_identity||fresh.revision!==root.revision)throw Error("material_root_changed");
    if(await this.options.shell.openPath(join(root.canonical,request.kind==="open_folder"?directory:relative)))throw Error("material_open_failed");return{kind:"opened"};
   });
  }finally{await original.close();}
 }
}

import { createHash } from "node:crypto";
import { artifactRefSchema } from "@onepix/domain";
import { creationResearchImportSchema, workspaceGrantPathPolicy, workspacePathAllows } from "@onepix/agent-contracts";
import { FileWorkspaceOwnerStore, type FileCreationResearchStore, type FsArtifactStore } from "@onepix/persistence";
import type { CreatorResearchBrowserContext } from "./creator-research-host.js";
import type { ResearchImportSource } from "./creator-research-browser.js";
import type { WorkspaceAuthority } from "./workspace-authority.js";
import type { ProjectFileService } from "./project-file-service.js";
import type { NativeWorkspacePort, NativeWorkspaceBinding } from "./workspace-host.js";
import { CreatorResearchAuthority, researchDigest } from "./creator-research-authority.js";
export interface CreatorResearchImportOptions {
 root:string;authority:CreatorResearchAuthority;workspaces:Pick<WorkspaceAuthority,"describe">;files:ProjectFileService;native:NativeWorkspacePort;store:FileCreationResearchStore;artifacts:FsArtifactStore;clock:{now():Date};changed?:(scope:{kind:"global"}|{kind:"project";project_id:string},paths:readonly string[])=>void;
}
/** Publishes only fully received, validated bytes under the existing native Workspace owner. */
export class CreatorResearchImportHost {
 constructor(readonly options:CreatorResearchImportOptions){}
 async commit(context:CreatorResearchBrowserContext,rawBytes:Uint8Array,source:ResearchImportSource){
  const bytes=Buffer.from(rawBytes),digest=createHash("sha256").update(bytes).digest("hex");
  if(!bytes.length||bytes.length>128*1024*1024||digest!==source.content_digest)throw Error("research_import_digest_mismatch");
  const format=validateResearchBytes(bytes,source.content_type),{owner}=context;
  if(owner.request.command.id!==`browser.${source.kind}`||!(owner.request.input&&typeof owner.request.input==="object"&&!Array.isArray(owner.request.input))||researchDigest(owner.request.input.observed)!==researchDigest(source.observed))throw Error("research_import_original_observation_mismatch");
  await context.revalidate();
  const descriptor=await this.options.workspaces.describe(owner.task_session_id),owners=new FileWorkspaceOwnerStore(this.options.root),workspace=await owners.get(owner.task_session_id);
  if(!workspace||workspace.revoked||workspace.task_id!==descriptor.task_id||workspace.scope.kind!==owner.scope||(workspace.scope.kind==="project"?workspace.scope.project_id:undefined)!==owner.project_id)throw Error("research_workspace_owner_mismatch");
  const root=await this.options.files.workspaceRoot(workspace.scope);
  if(root.root_identity!==workspace.root_identity||root.revision!==workspace.root_revision)throw Error("research_workspace_root_changed");
  const importId=`import_${owner.operation_id.slice(0,26)}`,previous=await this.options.store.getImport(workspace.task_id,importId);
  if(previous){if(previous.grant_id!==context.grant_id||previous.operation_id!==owner.operation_id||researchDigest(previous.source)!==researchDigest(source))throw Error("research_import_conflict");return previous;}
  const prefix=`${descriptor.output_prefix}/research`,path=`${prefix}/${owner.operation_id}.${format.extension}`;
  if(!workspacePathAllows(workspaceGrantPathPolicy({...workspace,output_prefix:descriptor.output_prefix}),path,"write"))throw Error("research_workspace_not_authorized");
  await this.options.files.assertPermissionPathSpelling(workspace.scope,path,context.signal);
  const operation_id=researchDigest({research_operation:owner.operation_id,kind:"workspace-import"});
  const binding_sha256=researchDigest({owner:context.grant_id,action:owner.operation_id,source,root:workspace.root_identity,path});
  const native:NativeWorkspaceBinding={project_root:root.canonical,root_identity:root.root_identity,lease_id:workspace.scope.kind==="project"?workspace.scope.project_id:"project_00000000000000000000000000",operation_id,binding_sha256};
  const revalidate=async()=>{await context.revalidate();const latest=await owners.get(owner.task_session_id),currentRoot=await this.options.files.workspaceRoot(workspace.scope);if(!latest||latest.revoked||researchDigest(latest)!==researchDigest(workspace)||currentRoot.canonical!==root.canonical||currentRoot.root_identity!==root.root_identity||currentRoot.revision!==root.revision)throw Error("research_workspace_owner_changed");await this.options.files.assertPermissionPathSpelling(workspace.scope,path,context.signal);};
  for(const directory of ["onepix-output",descriptor.output_prefix,prefix]){
   let exists=false;try{exists=(await this.options.files.statRelative({scope:workspace.scope,relative_path:directory})).node.kind==="directory";}catch{}
   if(exists)continue;
   const input={...native,operation_id:researchDigest({operation_id,directory}),binding_sha256:researchDigest({binding_sha256,directory}),operation:"mkdir" as const,source_kind:"directory" as const,path:directory,expected_sha256:null,max_bytes:0};
   const receipt=await this.options.native.mutate(input,revalidate,context.signal);
   if(!["committed","conflict"].includes(receipt.status))throw Error("research_workspace_directory_unavailable");
   this.options.files.invalidatePaths(workspace.scope,[directory]);
   if((await this.options.files.statRelative({scope:workspace.scope,relative_path:directory})).node.kind!=="directory")throw Error("research_workspace_directory_conflict");
  }
  await context.revalidate();context.markDispatched();
  const nativeReceipt=await this.options.native.mutate({...native,operation:"write",source_kind:"file",path,expected_sha256:null,max_bytes:bytes.length,content:{byte_count:bytes.length,sha256:digest,async *chunks(){yield bytes;}}},revalidate,context.signal);
  if(!["committed","retained"].includes(nativeReceipt.status)||nativeReceipt.sha256!==digest||nativeReceipt.byte_count!==bytes.length)throw Error("research_workspace_import_unavailable");
  // Once native commit exists, cancellation cannot erase its bytes or provenance.
  // Remaining work is immutable publication, checked against the original action.
  const retain=async()=>{const original=await this.options.authority.resolve(owner.request,"lookup");if(researchDigest(original)!==researchDigest(owner))throw Error("research_import_original_owner_changed");};
  this.options.files.invalidatePaths(workspace.scope,[path]);
  const stat=await this.options.files.statRelative({scope:workspace.scope,relative_path:path,max_bytes:bytes.length});
  if(stat.sha256!==digest||stat.node.size!==bytes.length)throw Error("research_import_workspace_digest_mismatch");
  const imported=await this.options.files.reference({scope:workspace.scope,node_id:stat.node.node_id,task_id:workspace.task_id},{expectedSha256:digest,maxBytes:bytes.length,admit:retain});
  await retain();
  let media;
  if(format.kind){
   const artifact=artifactRefSchema.parse({schema_version:1,id:`art_${owner.operation_id.slice(0,26)}`,task_id:workspace.task_id,kind:format.kind,digest});
   const record=await this.options.artifacts.put({task_id:workspace.task_id,kind:format.kind,path:`research/${artifact.id}.${format.extension}`,bytes});
   media={artifact,record};
  }
  const publication=creationResearchImportSchema.parse({schema_version:1,id:importId,grant_id:context.grant_id,operation_id:owner.operation_id,input_digest:owner.input_digest,task_session_id:owner.task_session_id,task_id:workspace.task_id,work_id:owner.work_id,scope:owner.scope,...(owner.project_id?{project_id:owner.project_id}:{}),source,workspace:{root_id:workspace.root_id,root_identity:workspace.root_identity,root_revision:workspace.root_revision,path,native_operation_id:operation_id,binding_sha256},resource:imported.resource,...(media?{media}:{}),byte_count:bytes.length,committed_at:this.options.clock.now().toISOString()});
  await this.options.store.publishImport(publication);this.options.changed?.(workspace.scope,[path]);return publication;
 }
}
function validateResearchBytes(bytes:Buffer,type:string):{extension:string;kind?:"image"|"video"|"audio"}{
 const prefix=bytes.subarray(0,16),ascii=prefix.toString("latin1");
 if(type==="image/png"&&bytes.length>=24&&prefix.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&bytes.readUInt32BE(16)>0&&bytes.readUInt32BE(20)>0)return {extension:"png",kind:"image"};
 if(type==="image/jpeg"&&prefix[0]===255&&prefix[1]===216&&prefix[2]===255)return {extension:"jpg",kind:"image"};
 if(type==="image/webp"&&ascii.startsWith("RIFF")&&ascii.slice(8,12)==="WEBP")return {extension:"webp",kind:"image"};
 if(type==="video/mp4"&&ascii.slice(4,8)==="ftyp")return {extension:"mp4",kind:"video"};
 if(type==="audio/wav"&&ascii.startsWith("RIFF")&&ascii.slice(8,12)==="WAVE")return {extension:"wav",kind:"audio"};
 if(type==="audio/mpeg"&&(ascii.startsWith("ID3")||prefix[0]===255&&(prefix[1]!&224)===224))return {extension:"mp3",kind:"audio"};
 if(type==="application/pdf"&&ascii.startsWith("%PDF-"))return {extension:"pdf"};
 if(type==="text/plain"){new TextDecoder("utf-8",{fatal:true}).decode(bytes);if(!bytes.includes(0))return {extension:"txt"};}
 throw Error("research_import_type_invalid");
}

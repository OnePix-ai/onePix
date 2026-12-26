import {randomBytes,createHash} from "node:crypto";
import {extname} from "node:path";
import {z} from "zod";
import {validateImage} from "@onepix/media/node";
import {workspaceFileScopeSchema} from "@onepix/contracts";
import {artifactRefSchema,taskAgentFileReferenceSchema,taskMessageImageTypeSchema,taskSessionIdSchema,type TaskAgentFileReference} from "@onepix/domain";
import {creationFileContextSchema,type CreationFileContext,workspacePathAllows,workspaceGrantPathPolicy} from "@onepix/agent-contracts";
import {canonicalCreationValue,creationFileMaterializationSchema,type ArtifactStore} from "@onepix/application";
import {MAX_TASK_RESOURCE_BYTES, FileCreationFileReferenceStore,FileCreationSessionStore,FileWorkspaceOwnerStore,type CreationFileCapture,type TaskResourceStore} from "@onepix/persistence";
import type {ProjectFileService} from "./project-file-service.js";
import type {WorkspaceAuthority} from "./workspace-authority.js";
import {verifyCreationFileMaterialization} from "../utility/task-session/creation-file-references.js";

const attachmentErrors = ["attachment_unsupported", "attachment_external_directory", "attachment_document_failed", "attachment_too_large", "attachment_unreadable"] as const;
export function attachmentErrorCode(error: unknown) {
  return attachmentErrors.find(value => error instanceof Error && error.message === value) ?? "attachment_unreadable";
}

const captureRequest=z.object({scope:workspaceFileScopeSchema,node_id:z.string().regex(/^project_node_[a-z0-9]{26}$/u).nullable(),task_session_id:taskSessionIdSchema.optional()}).strict();
const localRequest = captureRequest.omit({node_id:true}).extend({absolute_path:z.string().min(1).max(32768)}).strict();
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
type AccessCapture=Pick<CreationFileCapture,"root_identity"|"root_revision"|"relative_path"|"task_session_id"|"retained_resource">&{reference:Pick<TaskAgentFileReference,"scope">};
/** Native custody owner for explicit human file selections in durable conversations. */
export class NativeCreationFileReferences {
 readonly store:FileCreationFileReferenceStore;
 constructor(readonly options:{root:string;tasksRoot:string;files:Pick<ProjectFileService,"captureCreationFile"|"materializeCreationFile"|"captureLocalAttachment">;authority:Pick<WorkspaceAuthority,"describe"|"viewGrant">;artifacts:ArtifactStore;resources:TaskResourceStore}){this.store=new FileCreationFileReferenceStore(options.root);}
 /** Called by native file intake or explicit CLI selection only. No path is
  * ever returned to the renderer or forwarded to the model. */
 async captureLocal(raw: z.infer<typeof localRequest>, signal: AbortSignal = new AbortController().signal): Promise<TaskAgentFileReference> {
  signal.throwIfAborted();
  const id = `agent_file_${randomBytes(16).toString("hex")}`;
  let staged = false;
  try {
   const {scope, absolute_path, task_session_id} = localRequest.parse(raw);
   const relative_path = `message-files/${id}`;
   const source = await this.options.files.captureLocalAttachment(scope, absolute_path, signal, async root => {
    if (task_session_id) await this.#owner(task_session_id, {...root, reference: {scope}, relative_path, task_session_id}, signal, true);
   }, async reader => {
    await this.store.drafts.stage(id, reader, reader.size, reader.sha256, signal);
    staged = true;
   });
   if (source.kind === "workspace") return await this.capture({scope, node_id: source.node_id, task_session_id}, signal);
   const {digest, display_name, kind, ...metadata} = source;
   const reference = taskAgentFileReferenceSchema.parse({schema_version:1, id, scope, digest, display_name, kind});
   const capture: CreationFileCapture = {
    schema_version: 1, ...metadata, id, reference, relative_path, staged:true,
    ...(task_session_id ? {task_session_id} : {}),
   };
   if (task_session_id) await this.#owner(task_session_id, capture, signal, true);
   signal.throwIfAborted();
   await this.store.capture(capture);
   return reference;
  } catch (error) {
   if (staged) await this.store.drafts.discard(id).catch(() => {});
   signal.throwIfAborted();
   throw Error(attachmentErrorCode(error));
  }
 }

 async capture(raw:z.infer<typeof captureRequest>,signal:AbortSignal=new AbortController().signal):Promise<TaskAgentFileReference>{
  const request=captureRequest.parse(raw);signal.throwIfAborted();
  const source=await this.options.files.captureCreationFile({scope:request.scope,node_id:request.node_id},signal,request.task_session_id?async source=>{await this.#owner(request.task_session_id!,{reference:{scope:source.scope},relative_path:source.relative_path,root_identity:source.root_identity,root_revision:source.root_revision,task_session_id:request.task_session_id!},signal,true);}:undefined);
  const reference=taskAgentFileReferenceSchema.parse({schema_version:1,id:`agent_file_${randomBytes(16).toString("hex")}`,digest:source.digest,display_name:source.display_name,kind:source.kind,scope:source.scope});
  const capture:CreationFileCapture={schema_version:1,id:reference.id,reference,relative_path:source.relative_path,root_identity:source.root_identity,root_revision:source.root_revision,source_identity:source.source_identity,media_type:source.media_type,byte_count:source.byte_count,...("source_digest" in source?{source_digest:source.source_digest}:{}),...(request.task_session_id?{task_session_id:request.task_session_id}:{})};
  if(request.task_session_id)await this.#owner(request.task_session_id,capture,signal,true);
  signal.throwIfAborted();await this.store.capture(capture);signal.throwIfAborted();return reference;
 }
 async importImage(raw:{task_session_id:string;media_type:z.infer<typeof taskMessageImageTypeSchema>;base64:string;display_name?:string | undefined},signal:AbortSignal=new AbortController().signal):Promise<TaskAgentFileReference>{
  const sessionId=taskSessionIdSchema.parse(raw.task_session_id),mediaType=taskMessageImageTypeSchema.parse(raw.media_type);
  if(typeof raw.base64!=="string"||raw.base64.length>12*1024*1024||raw.base64.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/u.test(raw.base64))throw Error("message_image_invalid");
  const bytes=Buffer.from(raw.base64,"base64");
  if(!bytes.length||bytes.toString("base64")!==raw.base64)throw Error("message_image_invalid");
  validateImage(bytes,mediaType,`correlation_${randomBytes(13).toString("hex")}`,4096 * 4096);
  await this.options.authority.describe(sessionId);
  const owner=await new FileWorkspaceOwnerStore(this.options.root).get(sessionId);
  if(!owner||owner.revoked)throw Error("file_reference_access_denied");
  const extension=mediaType==="image/jpeg"?"jpg":mediaType.slice(6),id=`agent_file_${randomBytes(16).toString("hex")}`;
  const candidate=raw.display_name?.replace(/\.[a-z0-9]{1,8}$/iu,"").replace(/[\/\\\u0000-\u001f\u007f]/gu,"").trim().slice(0,240);
  const display_name=`${candidate||"image"}.${extension}`;
  const reference=taskAgentFileReferenceSchema.parse({schema_version:1,id,digest:createHash("sha256").update(bytes).digest("hex"),display_name,kind:"image",scope:owner.scope});
  const relative_path=`message-images/${id}.${extension}`;
  const check=async()=>{
   const active=await new FileWorkspaceOwnerStore(this.options.root).get(sessionId);
   if(!active||active.revoked||!same(active,owner))throw Error("file_reference_access_denied");
   signal.throwIfAborted();
  };
  const retained_resource=await this.options.resources.putDerivedMedia(owner.task_id,{bytes,mediaType,displayName:display_name},check,signal);
  await check();
  await this.store.capture({schema_version:1,id,reference,relative_path,root_identity:owner.root_identity,source_identity:owner.root_identity,root_revision:owner.root_revision,media_type:mediaType,byte_count:bytes.length,task_session_id:sessionId,retained_resource});
  await this.materialize(sessionId,reference,signal);
  return reference;
 }
 async previewImage(raw:{task_session_id:string;reference:TaskAgentFileReference},signal:AbortSignal=new AbortController().signal){
  const capture=await this.store.get(raw.reference.id);
  if(!capture?.retained_resource||capture.task_session_id!==raw.task_session_id||raw.reference.kind!=="image")throw Error("file_reference_access_denied");
  const context=await this.materialize(raw.task_session_id,raw.reference,signal);
  const resource=await this.options.resources.resolve(context.resource,signal);
  return {media_type:taskMessageImageTypeSchema.parse(context.media_type),base64:Buffer.from(resource.bytes).toString("base64")};
 }
 async #owner(sessionId:string,capture:AccessCapture,signal:AbortSignal,prepare=false){
  signal.throwIfAborted();if(prepare)await this.options.authority.describe(sessionId);
  // Publication admission runs inside the task writer. Read only original owner JSON here;
  // describe/viewGrant may acquire that same task queue and must stay outside the callback.
  const owner=await new FileWorkspaceOwnerStore(this.options.root).get(sessionId),state=await new FileCreationSessionStore(this.options.root).get(sessionId);
  if(!owner||!state||owner.revoked||!same(owner.scope,capture.reference.scope)||owner.root_identity!==capture.root_identity||owner.root_revision!==capture.root_revision||(!capture.retained_resource&&(owner.source_read_revoked||!workspacePathAllows(workspaceGrantPathPolicy({...owner,output_prefix:`onepix-output/${owner.task_id}`}),capture.relative_path,"read")))||capture.task_session_id&&capture.task_session_id!==sessionId)throw Error("file_reference_access_denied");
  signal.throwIfAborted();return {owner,state};
 }
 async materialize(sessionIdValue:string,raw:TaskAgentFileReference,signal:AbortSignal=new AbortController().signal):Promise<CreationFileContext>{
  const sessionId=taskSessionIdSchema.parse(sessionIdValue),reference=taskAgentFileReferenceSchema.parse(raw);signal.throwIfAborted();
  const capture=await this.store.get(reference.id);if(!capture||!same(capture.reference,reference))throw Error("file_reference_receipt_mismatch");
  const {owner,state}=await this.#owner(sessionId,capture,signal,true);
  const check=async()=>{const current=await this.#owner(sessionId,capture,signal);if(current.owner.task_id!==owner.task_id||current.owner.original_sha256!==owner.original_sha256||current.state.document.id!==state.document.id)throw Error("file_reference_owner_changed");};
  const claim=await this.store.bind({id:reference.id,task_session_id:sessionId,task_id:owner.task_id,work_id:state.document.id,original_owner_digest:owner.original_sha256});
  let receipt=claim.receipt;
  if(!receipt){
   const resource=capture.staged
    ? await this.store.drafts.import(capture,owner.task_id,this.options.resources,check,signal)
    : capture.retained_resource??await this.options.files.materializeCreationFile(capture,owner.task_id,check,signal);
   if(resource.task_id!==owner.task_id)throw Error("file_reference_owner_mismatch");
   const resolved = capture.byte_count > MAX_TASK_RESOURCE_BYTES
     ? await this.options.resources.snapshotStream(resource, signal)
     : await this.options.resources.resolve(resource, signal);
   await check();
   let media:Pick<import("@onepix/application").CreationFileMaterialization,"artifact"|"record">={};
   if(reference.kind!=="text"&&reference.kind!=="directory"){
    const artifact=artifactRefSchema.parse({schema_version:1,id:`art_${reference.id.slice(11,37)}`,task_id:owner.task_id,kind:reference.kind,digest:reference.digest});
    const extension=extname(reference.display_name).toLowerCase();if(!/^\.[a-z0-9]{1,8}$/u.test(extension))throw Error("file_reference_extension_invalid");
    const target = {task_id:owner.task_id, kind:reference.kind, path:`references/${reference.id}${extension}`, admit:check};
    const record = "bytes" in resolved
      ? await this.options.artifacts.put({...target,bytes:resolved.bytes})
      : await this.options.artifacts.putStream?.({...target,size:resolved.size,sha256:resolved.sha256,chunks:resolved.chunks});
    if (!record) throw Error("file_reference_stream_unavailable");
    media={artifact,record};
   }
   receipt=await this.store.complete(creationFileMaterializationSchema.parse({schema_version:1,id:reference.id,reference,task_session_id:sessionId,task_id:owner.task_id,work_id:state.document.id,original_owner_digest:owner.original_sha256,resource,media_type:resolved.mediaType,byte_count:resolved.size,...media}),check);
   if(capture.staged)await this.store.drafts.discard(capture.id).catch(()=>{});
  }else if(reference.kind==="directory")await this.options.files.materializeCreationFile(capture,owner.task_id,check,signal);
  await verifyCreationFileMaterialization({root:this.options.root,tasksRoot:this.options.tasksRoot,sessions:new FileCreationSessionStore(this.options.root),artifacts:this.options.artifacts},receipt,signal);
  await check();
  const materialization_digest=createHash("sha256").update(canonicalCreationValue(receipt)).digest("hex");
  if(reference.kind==="directory")return creationFileContextSchema.parse({schema_version:1,reference,resource:receipt.resource,materialization_digest,media_type:receipt.media_type,byte_count:receipt.byte_count,directory:{relative_path:capture.relative_path}});
  if(reference.kind!=="text")return creationFileContextSchema.parse({schema_version:1,reference,resource:receipt.resource,materialization_digest,media_type:receipt.media_type,byte_count:receipt.byte_count,media:{artifact:receipt.artifact,record:receipt.record,assessment:"unassessed"}});
  const resolved=await this.options.resources.resolve(receipt.resource,signal);await check();
  const full=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(resolved.bytes);let content="",content_bytes=0;
  for(const character of full){const size=Buffer.byteLength(character);if(content_bytes+size>32768)break;content+=character;content_bytes+=size;}
  return creationFileContextSchema.parse({schema_version:1,reference,resource:receipt.resource,materialization_digest,media_type:receipt.media_type,byte_count:receipt.byte_count,text:{content,content_bytes,total_bytes:resolved.size,truncated:content_bytes<resolved.size}});
 }
}

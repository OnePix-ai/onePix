import {createHash} from "node:crypto";
import {z} from "zod";
import {stylePreviewCaseSchema,resourceOperationIdSchema,resourceRevisionRefSchema,resourceRefSchema,resourceScopeSchema,isoDateTimeSchema,sha256Schema,taskIdSchema} from "@onepix/domain";
import {requireOwnerScope,type ResourceMutationContext} from "@onepix/application";
import {canonicalAgentJson,readAgentRecord,withAgentRecordLease,writeAgentRecord} from "./agent-record-file.js";
const namespace="style-preview-operations-v1";
const contextSchema=z.object({actor:z.enum(["user","agent","system"]),task_scope:resourceScopeSchema,allow_global:z.boolean(),allow_global_write:z.boolean().optional(),operation_id:resourceOperationIdSchema,timestamp:isoDateTimeSchema}).strict();
const inputSchema=z.object({ref:resourceRevisionRefSchema.refine(ref=>ref.kind==="style"),components:z.array(resourceRevisionRefSchema.refine(ref=>ref.kind==="style")).max(64),sample:stylePreviewCaseSchema}).strict();
const recordSchema=z.object({schema_version:z.literal(1),id:sha256Schema,input:inputSchema,context:contextSchema,task:z.object({id:taskIdSchema,directory_digest:sha256Schema}).strict().optional(),manifest_ref:resourceRefSchema.optional()}).strict();
export type StylePreviewCaseCacheRecord=z.infer<typeof recordSchema>;
type Input=z.input<typeof inputSchema>;
// Scene manifest v2 binds text planes to timed cues, so older derived cases need fresh admissions.
const identity=(value:Input)=>createHash("sha256").update(canonicalAgentJson({policy:"style-preview-case-cache-1",compiler:"style-scene-manifest-2-timed-cues-image-1-companion-1",render:"sequential-local-30000",fonts:"controlled-fonts-2",source:"style-case-1",mapping:"style-mechanisms-1",...inputSchema.parse(value),components:[...value.components].sort((a,b)=>canonicalAgentJson(a).localeCompare(canonicalAgentJson(b)))})).digest("hex");
const key=(record:StylePreviewCaseCacheRecord)=>`case-cache:${record.id}`;
/** Derived cache only; original task/render/media journals retain authority and finite budgets. */
export class FileStylePreviewCaseStore {
 readonly root:string;
 constructor(root:string){this.root=root;}
 read(raw:Input){const id=identity(raw);return readAgentRecord(this.root,namespace,`case-cache:${id}`,value=>recordSchema.parse(value),key);}
 async admit(raw:Input,context:ResourceMutationContext){
  const input=inputSchema.parse(raw),original=contextSchema.parse(context),id=identity(input);
  requireOwnerScope(original,input.ref.scope);for(const ref of input.components)requireOwnerScope(original,ref.scope);
  const actionKey="case-action:"+canonicalAgentJson({scope:original.task_scope,operation_id:original.operation_id});
  await withAgentRecordLease(this.root,namespace,actionKey,async()=>{
   const schema=z.object({key:z.string(),id:sha256Schema,context:contextSchema}).strict();
   const expected={key:actionKey,id,context:original},previous=await readAgentRecord(this.root,namespace,actionKey,value=>schema.parse(value),value=>value.key);
   if(previous&&canonicalAgentJson(previous)!==canonicalAgentJson(expected))throw Error("Style preview operation is already bound to another case");
   if(!previous)await writeAgentRecord(this.root,namespace,actionKey,expected);
  });
  return withAgentRecordLease(this.root,namespace,`case-cache:${id}`,async()=>{
   const previous=await this.read(input);if(previous){if(identity(previous.input)!==id)throw Error("Style case cache identity differs");return previous;}
   const record=recordSchema.parse({schema_version:1,id,input,context:original});await writeAgentRecord(this.root,namespace,`case-cache:${id}`,record);return record;
  });
 }
 async pinTask(original:StylePreviewCaseCacheRecord,task_id:string,directory_digest:string){
  return this.#update(original,current=>{
   const task={id:task_id,directory_digest};
   if(current.task&&canonicalAgentJson(current.task)!==canonicalAgentJson(task))throw Error("Style case task owner changed");
   return {...current,task};
  });
 }
 async complete(original:StylePreviewCaseCacheRecord,manifest:z.input<typeof resourceRefSchema>,directory_digest:string){
  return this.#update(original,current=>{
   const ref=resourceRefSchema.parse(manifest);
   if(!current.task||current.task.id!==ref.task_id||current.task.directory_digest!==directory_digest)throw Error("Style case completion has no original directory pin");
   if(current.manifest_ref&&canonicalAgentJson(current.manifest_ref)!==canonicalAgentJson(ref))throw Error("Style case completion changed");
   return {...current,manifest_ref:ref};
  });
 }
 async #update(original:StylePreviewCaseCacheRecord,update:(current:StylePreviewCaseCacheRecord)=>StylePreviewCaseCacheRecord){
  const expected=recordSchema.parse(original);
  return withAgentRecordLease(this.root,namespace,`case-cache:${expected.id}`,async()=>{
   const current=await this.read(expected.input);
   if(!current||canonicalAgentJson(current.context)!==canonicalAgentJson(expected.context)||!current||identity(current.input)!==expected.id)throw Error("Style case original action is unavailable");
   const next=recordSchema.parse(update(current));await writeAgentRecord(this.root,namespace,`case-cache:${expected.id}`,next);return next;
  });
 }
}

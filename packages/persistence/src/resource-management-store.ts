import { z } from "zod";
import { readdir } from "node:fs/promises";
import { resourceOperationIdSchema, resourceScopeSchema, sha256Schema } from "@onepix/domain";
import { ensureTasksRoot, ensureTaskDirectory, getExistingTasksRoot, getExistingTaskDirectory, readCreateOnlyAtomicJson, readOnlyCreateOnlyAtomicJson, writeAtomicCanonicalJsonIfAbsent } from "./atomic-json.js";
import { recordFileName } from "./agent-record-file.js";
import { resourceHash } from "./resource-commit-store.js";
const admissionSchema=z.object({schema_version:z.literal(1),operation_id:resourceOperationIdSchema,task_session_id:z.string(),event_id:z.string(),event_digest:sha256Schema,scope:resourceScopeSchema,input_digest:sha256Schema,timestamp:z.string(),input:z.json(),authority:z.object({kind:z.enum(["style","knowledge","memory","skill","asset"]),action:z.string(),scope:resourceScopeSchema,target:z.object({id:z.string(),scope:resourceScopeSchema.optional(),name:z.string().optional(),name_ambiguous:z.boolean().optional()}).strict().optional(),enabled:z.boolean().optional(),default_mode:z.enum(["set","clear"]).optional()}).strict().optional(),sources:z.array(z.object({handle:z.string(),kind:z.string(),digest:sha256Schema,media_type:z.string(),base64:z.string().max(2_796_204),byte_length:z.number().int().nonnegative().max(2_097_152).optional(),excerpt:z.string().max(512).optional(),provenance:z.string().max(4096)}).strict()).max(32)}).strict();
export type ResourceManagementAdmission=z.infer<typeof admissionSchema>;
/** Create-only admission and completion. Lookup reads never repair or publish. */
export class FileResourceManagementStore {
 readonly root:string;
 constructor(root:string){this.root=root;}
 private async directory(write:boolean){const root=write?await ensureTasksRoot(this.root):await getExistingTasksRoot(this.root);if(!root)return undefined;return write?ensureTaskDirectory(root.path,"resource-management-v1",root):getExistingTaskDirectory(root.path,"resource-management-v1",root);}
 private async read<T>(key:string,schema:z.ZodType<T>,readonly=false):Promise<T|undefined>{
  const directory=await this.directory(false);if(!directory)return undefined;
  const name=recordFileName(key);
  if((await readdir(directory.path)).some(entry=>entry.startsWith(`${name}.`)&&entry.endsWith(".bad")))throw Error("resource_management_quarantined");
  return (readonly?readOnlyCreateOnlyAtomicJson:readCreateOnlyAtomicJson)(directory.path,name,raw=>{const record=z.object({digest:sha256Schema,value:schema}).strict().parse(raw);if(resourceHash(record.value)!==record.digest)throw Error("resource_management_digest_mismatch");return record.value;},directory.identity,8*1024*1024);
 }
 async get(operation:string,readonly=false){return this.read(resourceOperationIdSchema.parse(operation),admissionSchema,readonly);}
 async admit(raw:ResourceManagementAdmission,check:()=>Promise<void>){
  const value=admissionSchema.parse(raw),prior=await this.get(value.operation_id);
  const verify=(saved:ResourceManagementAdmission)=>{if(resourceHash(saved)!==resourceHash(value))throw Error("resource_management_original_conflict");return saved;};
  if(prior)return verify(prior);
  const directory=(await this.directory(true))!;await check();
  await writeAtomicCanonicalJsonIfAbsent(directory.path,recordFileName(value.operation_id),{value,digest:resourceHash(value)},directory.identity,{},8*1024*1024);
  const saved=await this.get(value.operation_id);if(!saved)throw Error("resource_management_admission_missing");return verify(saved);
 }
 async result<T>(operation:string,schema:z.ZodType<T>,readonly=false){return this.read(`${resourceOperationIdSchema.parse(operation)}-result`,schema,readonly);}
 async complete<T>(operation:string,output:T,schema:z.ZodType<T>,check:()=>Promise<void>){
  const value=schema.parse(output),prior=await this.result(operation,schema);
  if(prior){if(resourceHash(prior)!==resourceHash(value))throw Error("resource_management_result_conflict");return prior;}
  const directory=(await this.directory(true))!;await check();
  await writeAtomicCanonicalJsonIfAbsent(directory.path,recordFileName(`${operation}-result`),{value,digest:resourceHash(value)},directory.identity,{},8*1024*1024);
  const saved=await this.result(operation,schema);if(!saved||resourceHash(saved)!==resourceHash(value))throw Error("resource_management_result_conflict");return saved;
 }
}

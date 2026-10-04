import {creationStateSchema} from "@onepix/application";
import {readNativeWorkspaceRegistration,NativeWorkspaceRegistrationUnavailable} from "./native-workspace-registration.js";
import {workspaceOwnerSchema} from "./workspace-owner-store.js";
import {createHash} from "node:crypto";
import {readdir} from "node:fs/promises";
import {join,dirname,basename} from "node:path";
import {nativeFileIdentitySchema} from "@onepix/domain";
import {parse as parseWithoutDuplicateKeys} from "json-dup-key-validator";
import {z} from "zod";
import {creationAdmissionSchema,creationInitializationSchema} from "@onepix/agent-contracts";
import {taskSessionIdSchema} from "@onepix/domain";
import {DirectoryGuard,getExistingTasksRoot} from "./atomic-json.js";
import {agentRecordNamespaceReference,canonicalAgentJson,readSourceAgentRecord,recordFileName,withAgentRecordLease,writeAgentRecord} from "./agent-record-file.js";
import {heldRecordLease} from "./agent-record-lease.js";
const namespace="creation-state-retirements-v1";
const originals=["creation-admissions-v1","creation-initializations-v1","workspace-owners-v1","creation-sessions-v1"] as const;
const digest=(bytes:Uint8Array|string)=>createHash("sha256").update(bytes).digest("hex");
const sha=z.string().regex(/^[a-f0-9]{64}$/u);
const fenceSchema=z.object({schema_version:z.literal(1),record_id:z.string(),task_session_id:taskSessionIdSchema,reason:z.enum(["obsolete_flat_resource_assertions","native_root_registration_required"]),archive_path:z.string().regex(/^creation-state-retirements-v1\/r[a-f0-9]{58}\.json$/u),sha256:sha}).strict();
const journalSchema=fenceSchema.extend({source_path:z.string().regex(/^(?:creation-(?:admissions|initializations|sessions)-v1|workspace-owners-v1)\/r[a-f0-9]{58}\.json(?:\..+\.bad)?$/u),source_identity:z.string(),byte_count:z.number().int().positive().max(1048576),source_schema_version:z.literal(1),classifier_version:z.literal(1),state:z.enum(["archived","retired"])}).strict();
export interface CreationRetirementItem {classification:"current"|"corrupt"|"unknown"|"retired";source_path:string;task_session_id?:string;archive_path?:string;sha256?:string}
const oldResources=z.array(z.object({id:z.string().min(1).max(128),kind:z.enum(["skill","style","knowledge","memory"]),version:z.string().min(1).max(128),digest:sha}).strict()).min(1).max(16384);
function classify(bytes:Uint8Array,name:string,sourceNamespace:typeof originals[number],nativeUpgrade=false):{classification:"current"|"corrupt"|"unknown"|"incompatible";task_session_id?:string}{
 let envelope:unknown;try{envelope=parseWithoutDuplicateKeys(new TextDecoder("utf-8",{fatal:true}).decode(bytes),false);}catch{return{classification:"corrupt"};}
 // Bound traversal before canonicalization so deeply nested unknown history stays unavailable.
 const pending:{value:unknown;depth:number}[]=[{value:envelope,depth:0}];let nodes=0;
 while(pending.length){const item=pending.pop()!;if(item.depth>64||++nodes>65536)return{classification:"unknown"};if(item.value&&typeof item.value==="object")for(const value of Object.values(item.value))pending.push({value,depth:item.depth+1});}
 const outer=z.object({schema_version:z.literal(1),digest:sha,record:z.record(z.string(),z.unknown())}).strict().safeParse(envelope);
 if(!outer.success||digest(canonicalAgentJson(outer.data.record))!==outer.data.digest)return{classification:"corrupt"};
 const value=outer.data.record;
 if(sourceNamespace==="workspace-owners-v1"){
  const old=workspaceOwnerSchema.extend({schema_version:z.literal(1),root_identity:z.string().regex(/^[0-9]+:[0-9]+$/u)}).safeParse(value);
  if(!old.success)return{classification:"unknown"};
  if(!name.startsWith(recordFileName(old.data.session_id)))return{classification:"corrupt"};
  return{classification:"incompatible",task_session_id:old.data.session_id};
 }
 if(sourceNamespace==="creation-sessions-v1"){
  const old=creationStateSchema.safeParse(value);
  if(!old.success)return{classification:"unknown"};
  if(!name.startsWith(recordFileName(old.data.session.task_session_id)))return{classification:"corrupt"};
  return{classification:nativeUpgrade?"incompatible":"current",task_session_id:old.data.session.task_session_id};
 }
 const schema=sourceNamespace==="creation-admissions-v1"?creationAdmissionSchema:creationInitializationSchema;
 const id=sourceNamespace==="creation-admissions-v1"?value.operation_id:value.task_session_id;
 if(typeof id!=="string"||!name.startsWith(recordFileName(id)))return{classification:"corrupt"};
 if(schema.safeParse(value).success)return{classification:nativeUpgrade?"incompatible":name.endsWith(".bad")?"corrupt":"current",task_session_id:taskSessionIdSchema.parse(value.task_session_id)};
 if(!oldResources.safeParse(value.resources).success||!schema.safeParse({...value,resources:[]}).success)return{classification:"unknown"};
 // Positive old envelope identity: never infer incompatibility merely from a failed current parse.
 const {schema_version:_schema,identity_digest,created_at:_created,admitted_at:_admitted,intent_journal_revision:_journal,input_digest:_input,source,...input}=value;
 const identity=sourceNamespace==="creation-admissions-v1"?((source as {kind?:unknown})?.kind==="direct"?{kind:"direct",...input}:{...input,source}):input;
 if(digest(canonicalAgentJson(identity))!==identity_digest)return{classification:"corrupt"};
 if(sourceNamespace==="creation-admissions-v1"&&digest(canonicalAgentJson(value.request))!==value.input_digest)return{classification:"corrupt"};
 return{classification:"incompatible",task_session_id:taskSessionIdSchema.parse(value.task_session_id)};
}
async function readBytes(path:string,stable:()=>Promise<void>){
 await stable();const root=dirname(dirname(path)),sourceNamespace=basename(dirname(path));
 const reader=heldRecordLease(root,sourceNamespace).read;if(!reader)throw Error("retirement_native_reader_required");
 const original=await reader.call(heldRecordLease(root,sourceNamespace),basename(path));await stable();
 const bytes=Buffer.from(original.bytes);if(bytes.length===0||bytes.length>1048576||digest(bytes)!==original.sha256)throw Error("retirement_source_changed");
 return{bytes,identity:nativeFileIdentitySchema.parse(original.identity),sha256:original.sha256};
}
/** Read-only, non-quarantining fence lookup: safe even inside an existing tier1/2 guard. */
export async function isCreationStateRetired(root:string,id:string):Promise<boolean>{
 const key=`session:${taskSessionIdSchema.parse(id)}`;
 return Boolean(await readSourceAgentRecord(root,namespace,key,value=>fenceSchema.parse(value),value=>value.record_id));
}
export async function assertCreationStateNotRetired(root:string,id:string):Promise<void>{if(await isCreationStateRetired(root,id))throw Error("creation_state_retired");}
export async function assertCreationRecordNotRetired(root:string,sourceNamespace:string,id:string):Promise<void>{
 if(!originals.some(value=>value===sourceNamespace))return;
 const key=`source:${sourceNamespace}:${recordFileName(id)}`;
 if(await readSourceAgentRecord(root,namespace,key,value=>journalSchema.parse(value),value=>value.record_id))throw Error("creation_state_retired");
}
/** Finite startup owner. No task/content/spend migration and no original file deletion. */
export async function retireKnownCreationState(root:string):Promise<{schema_version:1;items:readonly CreationRetirementItem[]}>{
 const items:CreationRetirementItem[]=[];
 let nativeUpgrade=false;
 try{nativeUpgrade=await readNativeWorkspaceRegistration(root)===undefined;}catch(error){if(!(error instanceof NativeWorkspaceRegistrationUnavailable))throw error;}
 await withAgentRecordLease(root,namespace,"startup",async()=>{
  const rootGuard=await DirectoryGuard.tryOpen(root);if(!rootGuard)throw Error("retirement_root_changed");
  const archiveDirectory=await agentRecordNamespaceReference(root,namespace);
  const archiveGuard=await DirectoryGuard.tryOpen(archiveDirectory.path,archiveDirectory.identity);if(!archiveGuard){await rootGuard.close();throw Error("retirement_root_changed");}
  try { let count=0;
  for(const sourceNamespace of originals){
   if(!nativeUpgrade&&sourceNamespace==="creation-sessions-v1")continue;
   const existing=await getExistingTasksRoot(join(root,sourceNamespace));if(!existing)continue;
   await withAgentRecordLease(root,sourceNamespace,"retirement-scan",async()=>{
    const guard=await DirectoryGuard.tryOpen(existing.path,existing.identity);if(!guard)throw Error("retirement_root_changed");
    const stable=async()=>{await rootGuard.assertStable(true);await archiveGuard.assertStable(true);await guard.assertStable(true);};
    try{for(const entry of await readdir(existing.path,{withFileTypes:true})){
     if(!/^r[a-f0-9]{58}\.json(?:\..+\.bad)?$/u.test(entry.name))continue;
     if(++count>10000)throw Error("retirement_scan_limit");
     if(!entry.isFile())throw Error("retirement_source_unavailable");
     const source_path=`${sourceNamespace}/${entry.name}`,source=await readBytes(join(root,source_path),stable);
     const result=classify(source.bytes,entry.name,sourceNamespace,nativeUpgrade);
     if(result.classification!=="incompatible"){items.push({classification:result.classification,source_path});continue;}
     // Canonical original record name also fences any positively recognized prior quarantine.
     const originalName=entry.name.slice(0,64),key=`source:${sourceNamespace}:${originalName}`;
     const archiveName=recordFileName(`archive:${source_path}:${source.sha256}`),archive_path=`${namespace}/${archiveName}`;
     let previous=await readSourceAgentRecord(root,namespace,key,value=>journalSchema.parse(value),value=>value.record_id);
     if(previous&&(previous.sha256!==source.sha256||previous.task_session_id!==result.task_session_id||previous.source_path!==source_path||previous.archive_path!==archive_path))throw Error("retirement_identity_conflict");
     if(!previous){
      const retirementDirectory=await agentRecordNamespaceReference(root,namespace);
      await stable();
      try{await heldRecordLease(root,namespace).write({name:archiveName,bytes:source.bytes,createOnly:true});}
      catch(error){let archived;try{archived=await readBytes(join(retirementDirectory.path,archiveName),stable);}catch{throw error;}if(archived.sha256!==source.sha256)throw error;}
      const archived=await readBytes(join(root,archive_path),stable);if(archived.sha256!==source.sha256||!archived.bytes.equals(source.bytes))throw Error("retirement_archive_mismatch");
      const recheck=await readBytes(join(root,source_path),stable);if(recheck.identity!==source.identity||recheck.sha256!==source.sha256)throw Error("retirement_source_changed");
      previous=journalSchema.parse({schema_version:1,record_id:key,task_session_id:result.task_session_id,reason:(nativeUpgrade||sourceNamespace==="workspace-owners-v1")?"native_root_registration_required":"obsolete_flat_resource_assertions",archive_path,sha256:source.sha256,source_path,source_identity:source.identity,byte_count:source.bytes.length,source_schema_version:1,classifier_version:1,state:"archived"});
      await stable();await writeAgentRecord(root,namespace,key,previous);
     }
     const archived=await readBytes(join(root,archive_path),stable);if(archived.sha256!==previous.sha256||archived.bytes.length!==previous.byte_count)throw Error("retirement_archive_mismatch");
     const fenceKey=`session:${previous.task_session_id}`;
     const existingFence=await readSourceAgentRecord(root,namespace,fenceKey,value=>fenceSchema.parse(value),value=>value.record_id);
     await stable();
     if(!existingFence)await writeAgentRecord(root,namespace,fenceKey,fenceSchema.parse({schema_version:1,record_id:fenceKey,task_session_id:previous.task_session_id,reason:previous.reason,archive_path:previous.archive_path,sha256:previous.sha256}));
     await stable();
     if(previous.state!=="retired")await writeAgentRecord(root,namespace,key,{...previous,state:"retired"});
     items.push({classification:"retired",source_path,task_session_id:previous.task_session_id,archive_path:previous.archive_path,sha256:previous.sha256});
    }await guard.assertStable(true);}finally{await guard.close();}
   });
  }
  }finally{await archiveGuard.close();await rootGuard.close();}
 });
 if(nativeUpgrade&&items.some(item=>item.classification==="corrupt"||item.classification==="unknown"))throw Error("native_workspace_retirement_unresolved");
 return{schema_version:1,items};
}

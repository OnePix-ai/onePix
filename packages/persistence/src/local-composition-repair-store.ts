import {createHash} from "node:crypto";
import {readdir} from "node:fs/promises";
import {z} from "zod";
import {validateLocalCompositionRepair,type LocalCompositionRepairV1} from "@onepix/application";
import {canonicalAgentJson,getExistingAgentRecordNamespaceReference,readAgentRecord,recordFileName,withAgentRecordLease,writeAgentRecord} from "./agent-record-file.js";
const namespace="pipeline-run-compositions-v1",id=z.string().min(1).max(256),digest=(value:unknown)=>createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
/** A single immutable child claim per canonical original owner; spent children never create a new claim. */
export class FileLocalCompositionRepairStore{
 readonly root:string;
 constructor(root:string){this.root=root;}
 async get(originalOwnerId:string){const key=`local-repair:${id.parse(originalOwnerId)}`,directory=await getExistingAgentRecordNamespaceReference(this.root,namespace);if(!directory)return undefined;const name=recordFileName(key);if((await readdir(directory.path)).some(entry=>entry.startsWith(`${name}.`)&&entry.endsWith(".bad")))throw Error("local_repair_quarantined");return readAgentRecord(this.root,namespace,key,value=>validateLocalCompositionRepair(value,digest),value=>`local-repair:${value.original_owner_id}`,directory.identity);}
 /** Full proof callbacks may acquire earlier journal leases, so only native ownership is rechecked inside this lease. */
 async claim(raw:LocalCompositionRepairV1,checks:{before:()=>Promise<void>;commit:()=>Promise<void>;after:()=>Promise<void>}){
  const value=validateLocalCompositionRepair(raw,digest);await checks.before();
  const saved=await withAgentRecordLease(this.root,namespace,`local-repair:${value.original_owner_id}`,async()=>{
   const current=await this.get(value.original_owner_id);
   if(current&&canonicalAgentJson(current)!==canonicalAgentJson(value))throw Error("local_repair_original_claim_conflict");
   await checks.commit();
   if(current)return current;
   await writeAgentRecord(this.root,namespace,`local-repair:${value.original_owner_id}`,value,undefined,{createOnly:true});return value;
  });
  // A refusal keeps the single claim spent but grants no execution; every effect still resolves fresh owner authority.
  await checks.after();return saved;
 }
}

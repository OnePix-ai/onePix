import {createHash} from "node:crypto";
import {readOnlyAssetRecord,recoverAssetRecord} from "./asset-evidence-read.js";
import { z } from "zod";
import { creationSourceRefreshSchema, type CreationSourceRefresh, creationSourceAdmissionSchema, creationSourceAdoptionSchema, type CreationSourceAdmission, type CreationSourceAdoption } from "@onepix/application";
import { canonicalAgentJson, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
const readSourceAdoptionEvidence=async<T>(root:string,namespace:string,id:string,parse:(value:unknown)=>T,key:(value:T)=>string,signal?:AbortSignal)=>{signal?.throwIfAborted();const result=await readOnlyAssetRecord(root,namespace,id,parse,key);signal?.throwIfAborted();return result;};
const namespace="creation-source-adoptions-v1";
const hash=(v:unknown)=>createHash("sha256").update(canonicalAgentJson(v)).digest("hex");
const headSchema=z.object({revision:z.number().int().safe().positive(),evidence_id:z.string().regex(/^refresh_[a-f0-9]{64}$/u),evidence_digest:z.string().regex(/^[a-f0-9]{64}$/u)}).strict();
type Head=z.infer<typeof headSchema>;
const evidenceSchema=z.object({schema_version:z.literal(1),id:headSchema.shape.evidence_id,observation:creationSourceRefreshSchema,previous:headSchema.nullable()}).strict().refine(v=>v.observation.revision===(v.previous?.revision??0)+1,"source_refresh_chain_revision");
function evidenceFor(observation:CreationSourceRefresh,previous:Head|null){return evidenceSchema.parse({schema_version:1,id:`refresh_${hash({adoption_id:observation.adoption_id,revision:observation.revision,action_id:observation.action_id,action_digest:observation.action_digest})}`,observation,previous});}
function headFor(value:z.infer<typeof evidenceSchema>):Head{return {revision:value.observation.revision,evidence_id:value.id,evidence_digest:hash(value)};}
const schema=z.object({schema_version:z.union([z.literal(1),z.literal(2)]),id:creationSourceAdoptionSchema.shape.id,source:creationSourceAdmissionSchema,receipt:creationSourceAdoptionSchema.optional(),refresh_history:z.array(creationSourceRefreshSchema).max(32).optional(),refresh_head:headSchema.optional(),refresh_base:headSchema.nullable().optional()}).strict().superRefine((v,c)=>{
 const fail=()=>c.addIssue({code:"custom",message:"source_refresh_history_mismatch"});
 if(v.receipt&&(v.receipt.id!==v.id||canonicalAgentJson(v.receipt.source)!==canonicalAgentJson(v.source)))fail();
 const history=v.refresh_history??[];
 if(v.schema_version===1&&(v.refresh_head!==undefined||v.refresh_base!==undefined))fail();
 if(v.schema_version===2&&(!v.refresh_head||v.refresh_base===undefined||!history.length))fail();
 let head=v.refresh_base??null;
 for(const item of history){
  if(!v.receipt||item.revision!==(head?.revision??0)+1||item.adoption_id!==v.id||item.task_session_id!==v.source.task_session_id||item.work_id!==v.source.work_id||item.receipt_digest!==hash(v.receipt)){fail();return;}
  head=headFor(evidenceFor(item,head));
 }
 if(new Set(history.map(item=>item.action_id)).size!==history.length)fail();
 if(v.schema_version===2&&hash(head)!==hash(v.refresh_head))fail();
});
type Saved=z.infer<typeof schema>;
/** Immutable adoption plus a bounded current index of its committed, immutable refresh chain. */
export class FileCreationSourceAdoptionStore {
 readonly root:string;
 constructor(root:string){this.root=root;}
 async get(id:string,signal?:AbortSignal){
  const saved=await readSourceAdoptionEvidence(this.root,namespace,creationSourceAdoptionSchema.shape.id.parse(id),v=>schema.parse(v),v=>v.id,signal);
  if(saved?.refresh_head)await this.readEvidence(saved,saved.refresh_head,signal);
  return saved;
 }
 private async readEvidence(saved:Saved,head:Head,signal?:AbortSignal){
  signal?.throwIfAborted();
  const value=await readSourceAdoptionEvidence(this.root,namespace,head.evidence_id,v=>evidenceSchema.parse(v),v=>v.id,signal);
  if(!value||!saved.receipt||hash(value)!==head.evidence_digest||value.id!==evidenceFor(value.observation,value.previous).id||value.observation.revision!==head.revision||value.observation.adoption_id!==saved.id||value.observation.receipt_digest!==hash(saved.receipt)||value.observation.task_session_id!==saved.source.task_session_id||value.observation.work_id!==saved.source.work_id)throw Error("source_refresh_evidence_mismatch");
  signal?.throwIfAborted();return value;
 }
 /** Reachability from the committed head is required; an orphan is never a successful result. */
 async getRefresh(id:string,revision:number,signal:AbortSignal){
  z.number().int().safe().positive().parse(revision);signal.throwIfAborted();
  const saved=await this.get(id,signal);if(!saved?.receipt)return undefined;
  if(saved.schema_version===1)return saved.refresh_history?.find(value=>value.revision===revision);
  let head=saved.refresh_head!;if(revision>head.revision)return undefined;
  while(true){
   signal.throwIfAborted();const value=await this.readEvidence(saved,head,signal);
   if(head.revision===revision)return value.observation;
   if(!value.previous||value.previous.revision!==head.revision-1)throw Error("source_refresh_chain_revision");
   head=value.previous;
  }
 }
 async refresh(observation:CreationSourceRefresh,expectedRevision:number,admit:()=>Promise<void>,signal?:AbortSignal){
  const value=creationSourceRefreshSchema.parse(observation);z.number().int().safe().min(0).max(Number.MAX_SAFE_INTEGER-1).parse(expectedRevision);
  return withAgentRecordLease(this.root,namespace,value.adoption_id,async()=>{
   const prior=await this.get(value.adoption_id,signal);if(!prior?.receipt)throw Error("source_adoption_incomplete");
   const history=prior.refresh_history??[],revision=prior.refresh_head?.revision??history.length;
   if(history.some(item=>item.action_id===value.action_id))throw Error("source_refresh_original_conflict");
   if(value.receipt_digest!==hash(prior.receipt))throw Error("source_refresh_receipt_mismatch");
   if(revision!==expectedRevision||value.revision!==expectedRevision+1||value.task_session_id!==prior.source.task_session_id||value.work_id!==prior.source.work_id)throw Error("source_refresh_revision_conflict");
   const publication={check:async()=>{signal?.throwIfAborted();await admit();signal?.throwIfAborted();},assertActive:()=>signal?.throwIfAborted()};
   const persist=async(item:CreationSourceRefresh,previous:Head|null)=>{
    const evidence=evidenceFor(item,previous),existing=await readSourceAdoptionEvidence(this.root,namespace,evidence.id,v=>evidenceSchema.parse(v),v=>v.id,signal).catch(()=>recoverAssetRecord(this.root,namespace,evidence.id,v=>evidenceSchema.parse(v),v=>v.id,publication.check));
    if(existing&&hash(existing)!==hash(evidence))throw Error("source_refresh_original_conflict");
    if(!existing)await writeAgentRecord(this.root,namespace,evidence.id,evidence,publication,{createOnly:true});
    return headFor(evidence);
   };
   let head=prior.refresh_head??null;
   // Preserve genuine v1 evidence before the first v2 pointer is published. Partial copies are unreachable.
   if(prior.schema_version===1)for(const old of history)head=await persist(old,head);
   const nextHead=await persist(value,head);
   let base=prior.refresh_base??null;
   if(history.length===32){const first=history[0]!;base=headFor(evidenceFor(first,base));}
   const next=schema.parse({...prior,schema_version:2,refresh_head:nextHead,refresh_base:base,refresh_history:[...history,value].slice(-32)});
   await writeAgentRecord(this.root,namespace,value.adoption_id,next,publication);return value;
  });
 }
 async reserve(id:string,source:CreationSourceAdmission){
  const value=schema.parse({schema_version:1,id,source});
  return withAgentRecordLease(this.root,namespace,id,async()=>{
   const prior=await this.get(id);
   if(prior){if(canonicalAgentJson(prior.source)!==canonicalAgentJson(value.source))throw Error("source_adoption_original_conflict");return prior;}
   await writeAgentRecord(this.root,namespace,id,value);return value;
  });
 }
 async finish(raw:CreationSourceAdoption,admit:()=>Promise<void>){
  const receipt=creationSourceAdoptionSchema.parse(raw);
  return withAgentRecordLease(this.root,namespace,receipt.id,async()=>{
   const prior=await this.get(receipt.id);
   if(!prior||canonicalAgentJson(prior.source)!==canonicalAgentJson(receipt.source)||prior.receipt&&canonicalAgentJson(prior.receipt)!==canonicalAgentJson(receipt))throw Error("source_adoption_original_conflict");
   if(prior.receipt)return prior.receipt;
   await admit();await writeAgentRecord(this.root,namespace,receipt.id,{...prior,receipt});return receipt;
  });
 }
}

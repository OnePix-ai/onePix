import { z } from "zod";
import { createHash, randomBytes } from "node:crypto";
import { readdir } from "node:fs/promises";
import { resourceRefSchema, type ResourceRef } from "@onepix/domain";
import { compositionExecutionBindingSchema, compositionExecutionIntentSchema, compositionExecutionJournalSchema, type CompositionExecutionBinding, type CompositionExecutionIntent, type CompositionExecutionJournal, type CompositionExecutionStage, type CompositionExecutionStore } from "@onepix/application";
import { getExistingAgentRecordNamespaceReference,canonicalAgentJson,readAgentRecord,recordFileName,withAgentRecordLease,writeAgentRecord } from "./agent-record-file.js";
const namespace="composition-executions-v1";
const budgetClaimSchema=z.object({schema_version:z.literal(1),id:z.string(),execution_id:z.string(),binding_digest:z.string().regex(/^[a-f0-9]{64}$/u)}).strict();
const hash=(value:unknown)=>createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
const same=(a:unknown,b:unknown)=>canonicalAgentJson(a)===canonicalAgentJson(b);
/** Host-only immutable admission and single-use attempts; absence of a terminal never refunds an attempt. */
export class FileCompositionExecutionStore implements CompositionExecutionStore{
 readonly #root:string;
 constructor(root:string){this.#root=root;}
 async #lookup(intent:CompositionExecutionIntent){
  const dir=await getExistingAgentRecordNamespaceReference(this.#root,namespace),name=recordFileName(`execution:${intent.execution_id}`);
  if(dir===undefined)return undefined;
  if((await readdir(dir.path)).some(entry=>entry.startsWith(`${name}.`)&&entry.endsWith(".bad")))throw Error("Composition execution has quarantined evidence");
  const journal=await readAgentRecord(this.#root,namespace,`execution:${intent.execution_id}`,v=>compositionExecutionJournalSchema.parse(v),v=>`execution:${v.binding.intent.execution_id}`,dir.identity);
  if(journal&&!same(journal.binding.intent,intent))throw Error("Composition execution intent identity differs");return journal;
 }
 async #read(binding:CompositionExecutionBinding){
  const journal=await this.#lookup(binding.intent);
  if(journal&&!same(journal.binding,binding))throw Error("Composition execution binding conflict");return journal;
 }
 /** Locate existing proof only; the calling host must authenticate its completed owner. */
 async lookup(raw:CompositionExecutionIntent){
  const intent=compositionExecutionIntentSchema.parse(raw),journal=await this.#lookup(intent);
  if(!journal)return undefined;
  await this.#claim(journal.binding,false);return journal;
 }
 async #claim(binding:CompositionExecutionBinding,create:boolean){
  const id=`budget:${binding.budget.id}`,dir=await getExistingAgentRecordNamespaceReference(this.#root,namespace),name=recordFileName(id);
  if(dir===undefined)throw Error("Composition original budget claim is missing");
  if((await readdir(dir.path)).some(entry=>entry.startsWith(`${name}.`)&&entry.endsWith(".bad")))throw Error("Composition budget has quarantined evidence");
  const expected={schema_version:1 as const,id,execution_id:binding.intent.execution_id,binding_digest:hash(binding)};
  const old=await readAgentRecord(this.#root,namespace,id,v=>budgetClaimSchema.parse(v),v=>v.id,dir.identity);
  if(old){if(!same(old,expected))throw Error("Composition budget binding conflict");return;}
  if(!create)throw Error("Composition original budget claim is missing");
  await writeAgentRecord(this.#root,namespace,id,expected);
 }
 async admit(raw:CompositionExecutionBinding){
  const binding=compositionExecutionBindingSchema.parse(raw),existing=await this.#read(binding);
  if(existing){await this.#claim(binding,false);return existing;}
  return withAgentRecordLease(this.#root,namespace,`budget:${binding.budget.id}`,async()=>
   withAgentRecordLease(this.#root,namespace,`execution:${binding.intent.execution_id}`,async()=>{
    // Another admission can win before either lease. Its original claim may not be recreated.
    const old=await this.#read(binding);await this.#claim(binding,old===undefined);
    if(old)return old;
    const journal=compositionExecutionJournalSchema.parse({schema_version:1,binding,attempts:{}});await this.#write(journal);return journal;
   })
  );
 }
 async get(raw:CompositionExecutionBinding){const binding=compositionExecutionBindingSchema.parse(raw);await this.#claim(binding,false);const journal=await this.#read(binding);if(!journal)throw Error("Composition execution admission is missing");return journal;}
 async #write(journal:CompositionExecutionJournal){await writeAgentRecord(this.#root,namespace,`execution:${journal.binding.intent.execution_id}`,compositionExecutionJournalSchema.parse(journal));}
 async reserve(raw:CompositionExecutionBinding,stage:CompositionExecutionStage){const binding=compositionExecutionBindingSchema.parse(raw),existing=(await this.get(binding)).attempts[stage];
  if(existing)return{status:"existing" as const,attempt:existing};
  return withAgentRecordLease(this.#root,namespace,`execution:${binding.intent.execution_id}`,async()=>{
  const journal=await this.get(binding),old=journal.attempts[stage];if(old)return{status:"existing" as const,attempt:old};
  const started_at=Date.now(),attempt={dispatch:"prepared" as const,started_at,deadline_at:started_at+binding.budget[stage].max_duration_ms,correlation_id:`correlation_${randomBytes(13).toString("hex")}`};
  await this.#write({...journal,attempts:{...journal.attempts,[stage]:attempt}});return{status:"reserved" as const,attempt};
 });}
 async claimDispatch(raw:CompositionExecutionBinding,stage:CompositionExecutionStage,correlationId:string):Promise<boolean>{
  const binding=compositionExecutionBindingSchema.parse(raw);
  return withAgentRecordLease(this.#root,namespace,`execution:${binding.intent.execution_id}`,async()=>{
   const journal=await this.get(binding),attempt=journal.attempts[stage];
   if(!attempt||attempt.correlation_id!==correlationId)throw Error("Composition dispatch attempt identity differs");
   // A historical reservation has no evidence that dispatch did not happen.
   if(attempt.dispatch!=="prepared")return false;
   if(Date.now()>=attempt.deadline_at)throw Error("Composition execution elapsed budget exceeded");
   await this.#write({...journal,attempts:{...journal.attempts,[stage]:{...attempt,dispatch:"dispatched"}}});
   return true;
  });
 }
 async #attach(raw:CompositionExecutionBinding,stage:CompositionExecutionStage,field:"capture_ref"|"terminal_ref",rawRef:ResourceRef){const binding=compositionExecutionBindingSchema.parse(raw),ref=resourceRefSchema.parse(rawRef);await withAgentRecordLease(this.#root,namespace,`execution:${binding.intent.execution_id}`,async()=>{
  const journal=await this.get(binding),attempt=journal.attempts[stage];if(!attempt)throw Error("Composition execution attempt is missing");if(attempt[field]&&!same(attempt[field],ref))throw Error("Composition execution receipt conflict");
  await this.#write({...journal,attempts:{...journal.attempts,[stage]:{...attempt,[field]:ref}}});
 });}
 capture(binding:CompositionExecutionBinding,stage:CompositionExecutionStage,ref:ResourceRef){return this.#attach(binding,stage,"capture_ref",ref);}
 complete(binding:CompositionExecutionBinding,stage:CompositionExecutionStage,ref:ResourceRef){return this.#attach(binding,stage,"terminal_ref",ref);}
}

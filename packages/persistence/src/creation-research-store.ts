import { FileWorkspaceOwnerStore } from "./workspace-owner-store.js";
import { createHash } from "node:crypto";
import { creationResearchDestinationSchema, creationResearchNativeImportSchema, type CreationResearchDestinationV1, type CreationResearchNativeImportV1 } from "@onepix/agent-contracts";
import { z } from "zod";
import { taskIdSchema } from "@onepix/domain";
import { creationResearchImportSchema, type CreationResearchImportV1, creationResearchGrantSchema, creationResearchActionSchemaV1, creationResearchLedgerSchema, creationResearchOutcomeSchema, creationResearchReceiptSchema, type CreationResearchLedgerV1, type CreationResearchGrantV1, type CreationResearchActionV1, type CreationResearchOutcomeV1, type CreationResearchReservationV1 } from "@onepix/agent-contracts";
import { canonicalAgentJson, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
import { readCreationContextEvidence } from "./creation-context-evidence-file.js";
type ResearchBudget = CreationResearchGrantV1["authorization"]["budget"];
// Apply live ceilings under the grant lease. Keep the admitted authority, receipt bindings and accrued usage intact.
function restrictedBudget(original:ResearchBudget,limit?:ResearchBudget):ResearchBudget {
 if(!limit)return original;
 const cap=(a:number|null,b:number|null)=>a===null?b:b===null?a:Math.min(a,b);
 return {...original,
  max_operations:cap(original.max_operations,limit.max_operations),
  max_network_requests:cap(original.max_network_requests,limit.max_network_requests),
  max_bytes:cap(original.max_bytes,limit.max_bytes),max_time_ms:cap(original.max_time_ms,limit.max_time_ms)};
}
const namespace="creation-research-v1";
const grantId=z.string().regex(/^research_grant_[a-f0-9]{64}$/u);
const operationId=z.string().regex(/^[a-f0-9]{64}$/u);
const receiptKey=(grant:string,operation:string)=>`${grant}:${operation}`;
const same=(a:unknown,b:unknown)=>canonicalAgentJson(a)===canonicalAgentJson(b);
const hash=(value:unknown)=>createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
const matchesNativeImport=(destination:CreationResearchDestinationV1,imported:CreationResearchImportV1)=>{
 const intent=destination.native_import;
 return !intent||(same(intent.source,imported.source)&&intent.byte_count===imported.byte_count&&intent.path===imported.workspace.path&&intent.write.operation_id===imported.workspace.native_operation_id&&intent.write.binding_sha256===imported.workspace.binding_sha256&&intent.format.kind===imported.media?.artifact.kind);
};
const actionOf=(value:CreationResearchReservationV1):CreationResearchActionV1=>({operation_id:value.operation_id,action_id:value.action_id,input_digest:value.input_digest,tool_id:value.tool_id,cost:value.cost});
/** Original research evidence/accounting only. Never submits or guesses lost effects. */
export class FileCreationResearchStore {
 readonly root:string;
 readonly clock:{now():Date};
 constructor(root:string,clock:{now():Date}){this.root=root;this.clock=clock;}
 get(rawId:string){const id=grantId.parse(rawId);return readCreationContextEvidence(this.root,namespace,id,value=>creationResearchLedgerSchema.parse(value),value=>value.grant.id);}
 getImportDestination(rawGrant:string,rawOperation:string){
  const key=`destination:${grantId.parse(rawGrant)}:${operationId.parse(rawOperation)}`;
  return readCreationContextEvidence(this.root,namespace,key,value=>creationResearchDestinationSchema.parse(value),value=>`destination:${value.grant_id}:${value.operation_id}`);
 }
 async prepareImportDestination(raw:CreationResearchDestinationV1){
  const value=creationResearchDestinationSchema.parse(raw),key=`destination:${value.grant_id}:${value.operation_id}`;
  return withAgentRecordLease(this.root,namespace,value.grant_id,async()=>{
   const ledger=await this.get(value.grant_id),operation=ledger?.operations.find(item=>item.operation_id===value.operation_id);
   const owner=await new FileWorkspaceOwnerStore(this.root).get(value.task_session_id);
   if(value.phase!=="prepared"||value.native_import!==undefined||!ledger||!operation||operation.input_digest!==value.input_digest||!["browser.download","browser.screenshot"].includes(operation.tool_id)||ledger.grant.task_session_id!==value.task_session_id||ledger.grant.work_id!==value.work_id||!owner||owner.task_id!==value.task_id||owner.root_id!==value.root_id||value.workspace_owner_digest!==hash(owner)||value.output_prefix!==`onepix-output/${owner.task_id}`||!same(owner.scope,ledger.grant.scope==="project"?{kind:"project",project_id:ledger.grant.project_id}:{kind:"global"})||owner.revoked)throw Error("research_destination_not_owned");
   const previous=await this.getImportDestination(value.grant_id,value.operation_id);
   if(previous){const {native_import:_intent,...identity}=previous;if(!same({...identity,phase:"prepared"},value))throw Error("research_destination_conflict");return previous;}
   await writeAgentRecord(this.root,namespace,key,value);return value;
  });
 }
 async beginImport(raw:CreationResearchDestinationV1,rawIntent:CreationResearchNativeImportV1){
  const {native_import:_previousIntent,...value}=creationResearchDestinationSchema.parse(raw),intent=creationResearchNativeImportSchema.parse(rawIntent);
  const operation_id=hash({research_operation:value.operation_id,kind:"workspace-import"});
  const binding_sha256=hash({owner:value.grant_id,action:value.operation_id,source:intent.source,root:value.root_identity,path:intent.path});
  const directories=["onepix-output",value.output_prefix,`${value.output_prefix}/research`].map(path=>({path,operation_id:hash({operation_id,directory:path}),binding_sha256:hash({binding_sha256,directory:path})}));
  if(hash(intent.root_path)!==value.root_path_digest||intent.path!==`${value.output_prefix}/research/${value.operation_id}.${intent.format.extension}`||!same(intent.write,{operation_id,binding_sha256})||!same(intent.directories,directories))throw Error("research_native_import_conflict");
  return withAgentRecordLease(this.root,namespace,value.grant_id,async()=>{
   const previous=await this.getImportDestination(value.grant_id,value.operation_id);
   const {native_import:previousIntent,...identity}=previous??{};
   if(!previous||!same({...identity,phase:"prepared"},{...value,phase:"prepared"}))throw Error("research_destination_conflict");
   const owner=await new FileWorkspaceOwnerStore(this.root).get(value.task_session_id);
   if(!owner||owner.revoked||hash(owner)!==value.workspace_owner_digest||intent.lease_id!==(owner.scope.kind==="project"?owner.scope.project_id:"project_00000000000000000000000000"))throw Error("research_native_import_conflict");
   if(previous.phase==="importing"){if(!same(previousIntent,intent))throw Error("research_native_import_conflict");return previous;}
   const next={...previous,phase:"importing" as const,native_import:intent};
   await writeAgentRecord(this.root,namespace,`destination:${value.grant_id}:${value.operation_id}`,next);return next;
  });
 }
 async #receipt(grant:string,operation:string){return readCreationContextEvidence(this.root,namespace,receiptKey(grantId.parse(grant),operationId.parse(operation)),value=>creationResearchReceiptSchema.parse(value),value=>receiptKey(value.grant_id,value.operation.operation_id));}
 async getImport(task:string,id:string){
  const key=`import:${taskIdSchema.parse(task)}:${z.string().regex(/^import_[a-f0-9]{26}$/u).parse(id)}`;
  return readCreationContextEvidence(this.root,namespace,key,value=>creationResearchImportSchema.parse(value),value=>`import:${value.task_id}:${value.id}`);
 }
 async #committedImport(ledger:CreationResearchLedgerV1,reservation:CreationResearchReservationV1){
  if(!["browser.download","browser.screenshot"].includes(reservation.tool_id))return undefined;
  const workspace=await new FileWorkspaceOwnerStore(this.root).get(ledger.grant.task_session_id);
  if(!workspace)return undefined;
  const imported=await this.getImport(workspace.task_id,`import_${reservation.operation_id.slice(0,26)}`);
  if(!imported)return undefined;
  if(imported.grant_id!==ledger.grant.id||imported.operation_id!==reservation.operation_id||imported.input_digest!==reservation.input_digest||imported.task_session_id!==ledger.grant.task_session_id||imported.work_id!==ledger.grant.work_id||imported.scope!==ledger.grant.scope||imported.project_id!==ledger.grant.project_id||`browser.${imported.source.kind}`!==reservation.tool_id||imported.workspace.root_id!==workspace.root_id)throw Error("research_import_receipt_conflict");
  const destination=await this.getImportDestination(ledger.grant.id,reservation.operation_id);
  if(destination&&(destination.phase!=="importing"||destination.task_id!==imported.task_id||destination.root_id!==imported.workspace.root_id||destination.root_identity!==imported.workspace.root_identity||destination.root_revision!==imported.workspace.root_revision||!matchesNativeImport(destination,imported)))throw Error("research_import_receipt_conflict");
  return imported;
 }
 async publishImport(raw:CreationResearchImportV1){
  const value=creationResearchImportSchema.parse(raw);
  return withAgentRecordLease(this.root,namespace,value.grant_id,async()=>{
   const ledger=await this.get(value.grant_id),operation=ledger?.operations.find(operation=>operation.operation_id===value.operation_id);
   if(!ledger||!operation||operation.input_digest!==value.input_digest||operation.tool_id!==`browser.${value.source.kind}`||ledger.grant.task_session_id!==value.task_session_id||ledger.grant.work_id!==value.work_id||ledger.grant.scope!==value.scope||ledger.grant.project_id!==value.project_id)throw Error("research_import_not_owned");
   const previous=await this.getImport(value.task_id,value.id);if(previous){if(!same(previous,value))throw Error("research_import_conflict");return previous;}
   const destination=await this.getImportDestination(value.grant_id,value.operation_id);
   if(destination&&(destination.phase!=="importing"||destination.task_id!==value.task_id||destination.root_id!==value.workspace.root_id||destination.root_identity!==value.workspace.root_identity||destination.root_revision!==value.workspace.root_revision||!value.workspace.path.startsWith(`${destination.output_prefix}/research/`)||!matchesNativeImport(destination,value)))throw Error("research_import_destination_mismatch");
   await writeAgentRecord(this.root,namespace,`import:${value.task_id}:${value.id}`,value);return value;
  });
 }
 async reserve(rawGrant:CreationResearchGrantV1,rawAction:CreationResearchActionV1,admit:()=>Promise<void>,actionTimeoutMs=60000,limit?:ResearchBudget){
  const grant=creationResearchGrantSchema.parse(rawGrant),action=creationResearchActionSchemaV1.parse(rawAction);
  const timeout=z.number().int().min(1).max(3600000).parse(actionTimeoutMs);
  return withAgentRecordLease(this.root,namespace,grant.id,async()=>{
   const current=await this.get(grant.id);
   if(current&&!same(current.grant,grant))throw Error("research_original_grant_conflict");
   const existing=current?.operations.find(value=>value.operation_id===action.operation_id);
   if(existing){if(!same(actionOf(existing),action))throw Error("research_operation_conflict");return {created:false,reservation:existing};}
   if(!grant.authorization.allowed_actions.includes(action.tool_id))throw Error("research_action_not_authorized");
   const budget=restrictedBudget(grant.authorization.budget,limit);
   const ledger=current??creationResearchLedgerSchema.parse({schema_version:1,grant,usage:{operations:0,network_requests:0,bytes:0,time_ms:0,cost_microunits:0,unknown_cost_operations:0},operations:[]});
   // A completed receipt can survive a lost accounting write. Reconcile only at
   // this next mutation admission; read-only lookup never repairs the ledger.
   for(const reserved of ledger.operations){
    if(reserved.status!=="reserved")continue;
    const receipt=await this.#receipt(grant.id,reserved.operation_id);
    const imported=receipt?undefined:await this.#committedImport(ledger,reserved);
    if(!receipt&&!imported)continue;
    if(receipt&&!same(receipt.operation,actionOf(reserved)))throw Error("research_receipt_conflict");
    const completedAt=receipt?.completed_at??imported!.committed_at;
    const elapsed=Math.max(0,Math.min(reserved.time_reserved_ms,Date.parse(completedAt)-Date.parse(reserved.started_at)));
    ledger.usage.time_ms-=reserved.time_reserved_ms-elapsed;
    reserved.status=receipt?.outcome.status??"succeeded";
   }
   const cost=action.cost.kind==="known"?action.cost.microunits:0;
   const duration=budget.max_time_ms===null?timeout:Math.min(timeout,budget.max_time_ms-ledger.usage.time_ms);
   if(budget.max_operations!==null&&ledger.usage.operations>=budget.max_operations||duration<=0||budget.max_network_requests!==null&&ledger.usage.network_requests>=budget.max_network_requests||budget.max_bytes!==null&&ledger.usage.bytes>=budget.max_bytes)throw Error("research_budget_exhausted");
   await admit();
   const now=this.clock.now().getTime();if(!Number.isFinite(now))throw Error("research_clock_invalid");
   const reservation:CreationResearchReservationV1={...action,started_at:new Date(now).toISOString(),deadline:new Date(now+duration).toISOString(),time_reserved_ms:duration,status:"reserved"};
   ledger.operations.push(reservation);ledger.usage.operations++;ledger.usage.time_ms+=duration;
   // Keep the existing summary representable. Every reservation retains its exact amount.
   ledger.usage.cost_microunits=Math.min(Number.MAX_SAFE_INTEGER,ledger.usage.cost_microunits+cost);
   if(action.cost.kind==="unknown")ledger.usage.unknown_cost_operations++;
   await writeAgentRecord(this.root,namespace,grant.id,creationResearchLedgerSchema.parse(ledger));
   return {created:true,reservation};
  });
 }
 async consume(rawGrant:string,rawOperation:string,rawUsage:{network_requests:number;bytes:number},limit?:ResearchBudget){
  const grant=grantId.parse(rawGrant),operation=operationId.parse(rawOperation);
  const usage=z.object({network_requests:z.number().int().nonnegative().safe(),bytes:z.number().int().nonnegative().safe()}).strict().parse(rawUsage);
  return withAgentRecordLease(this.root,namespace,grant,async()=>{
   const ledger=await this.get(grant),reservation=ledger?.operations.find(value=>value.operation_id===operation);
   if(!ledger||!reservation||reservation.status!=="reserved"||await this.#receipt(grant,operation))throw Error("research_operation_unavailable");
   if(this.clock.now().getTime()>=Date.parse(reservation.deadline))throw Error("research_deadline_exhausted");
   const budget=restrictedBudget(ledger.grant.authorization.budget,limit);
   if(budget.max_network_requests!==null&&ledger.usage.network_requests+usage.network_requests>budget.max_network_requests||budget.max_bytes!==null&&ledger.usage.bytes+usage.bytes>budget.max_bytes)throw Error("research_budget_exhausted");
   ledger.usage.network_requests+=usage.network_requests;ledger.usage.bytes+=usage.bytes;
   await writeAgentRecord(this.root,namespace,grant,creationResearchLedgerSchema.parse(ledger));
  });
 }
 async finish(rawGrant:string,rawOperation:string,rawOutcome:CreationResearchOutcomeV1){
  const grant=grantId.parse(rawGrant),operation=operationId.parse(rawOperation),outcome=creationResearchOutcomeSchema.parse(rawOutcome);
  return withAgentRecordLease(this.root,namespace,grant,async()=>{
   const ledger=await this.get(grant),reservation=ledger?.operations.find(value=>value.operation_id===operation);
   if(!ledger||!reservation)throw Error("research_operation_unavailable");
   const previous=await this.#receipt(grant,operation);
   if(previous&&!same(previous.outcome,outcome))throw Error("research_receipt_conflict");
   const receipt=previous??creationResearchReceiptSchema.parse({schema_version:1,grant_id:grant,operation:actionOf(reservation),completed_at:this.clock.now().toISOString(),outcome});
   if(!previous)await writeAgentRecord(this.root,namespace,receiptKey(grant,operation),receipt);
   if(reservation.status==="reserved"){
    const elapsed=Math.max(0,Math.min(reservation.time_reserved_ms,Date.parse(receipt.completed_at)-Date.parse(reservation.started_at)));
    ledger.usage.time_ms-=reservation.time_reserved_ms-elapsed;reservation.status=outcome.status;
    await writeAgentRecord(this.root,namespace,grant,creationResearchLedgerSchema.parse(ledger));
   }
   return receipt.outcome;
  });
 }
 async lookup(rawGrant:string,rawOperation:string){
  const grant=grantId.parse(rawGrant),operation=operationId.parse(rawOperation);
  const ledger=await this.get(grant),reservation=ledger?.operations.find(value=>value.operation_id===operation);
  if(!reservation)return undefined;
  const receipt=await this.#receipt(grant,operation);
  if(receipt){if(!same(receipt.operation,actionOf(reservation)))throw Error("research_receipt_conflict");return receipt.outcome;}
  const imported=await this.#committedImport(ledger!,reservation);
  if(imported)return creationResearchOutcomeSchema.parse({status:"succeeded",output:{imported,source:imported.source,observation:null,recovered:true,missing:"Fresh page observation is unavailable; original committed material is retained."}});
  return {status:"unknown" as const,output:{reason:"original_research_reply_unavailable"}};
 }
}

import {creationOperationOutcome} from "./creation-operation-outcome.js";
import type {CreationJournalEventV2} from "@onepix/agent-contracts";
import {CreationSuccessRepetition,type MatchedCommand} from "./creation-success-repetition.js";

type Proposal={id:string;sequence:number;kind:unknown};
type Chain={stage:string;revision:number;tool:string;attempts:number;retryable:boolean;failure_sequence:number;
 proposal?:Proposal|undefined;chargedRequest?:string|undefined;reads?:Set<string>};
const record=(value:unknown):Record<string,unknown>|undefined=>value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
const cannotRecover=/AUTHORIZATION_DENIED|BUDGET_EXCEEDED|AUTHENTICATION_FAILED|PERMISSION_DENIED|QUOTA_EXCEEDED|CONFIG_INVALID|not_authorized|scope_denied|action_not_owned|cancelled|invalid_credentials|protected_resource|operation_conflict/iu;
function retryable(output:unknown,tool:string):boolean{
 const value=record(output),rejection=record(value?.rejection);return !(tool.startsWith("workspace.")&&value?.status==="denied")&&!creationOperationOutcome("failed",output,tool).deniesRetry&&!cannotRecover.test(`${value?.code??""} ${value?.reason??""} ${value?.status??""} ${record(value?.error)?.code??""} ${record(value?.failure)?.code??""} ${rejection?.code??""} ${rejection?.reason??""}`);
}
function unapplied(output:unknown):boolean{const value=record(output);return value?.applied===false||value?.saved===false||value?.rejection!==undefined;}
function downloadedMedia(output:unknown):boolean{
 const value=record(output),imported=record(value?.imported),media=record(imported?.media??value?.media),artifact=record(media?.artifact);
 return typeof artifact?.digest==="string"&&typeof artifact?.task_id==="string"&&typeof artifact?.id==="string";
}
function authoredResource(output:unknown):boolean{
 const value=record(output);
 return value?.saved===true&&["settled","not_required"].includes(String(value.settlement))&&record(record(value.receipt)?.resource_ref)!==undefined;
}

// Only a host validation failure linked to a rejected proposal proves that no
// generation was admitted. Provider errors and uncertain outcomes never qualify.
function rejectedProposal(command:MatchedCommand|undefined,output:Record<string,unknown>|undefined):Proposal|undefined{
 if(command?.tool!=="pipeline.execute"||output?.reason!=="creation_execution_input_invalid")return;
 const locator=record(output.failed_command_proposal),validation=record(output.validation);
 if(validation?.schema_version!==1||!Array.isArray(validation.issues)||!validation.issues.length||
    locator?.history_tool!=="creation.history.read"||locator.decision_event_id!==command.decisionId||locator.event_sequence!==command.sequence)return;
 return {id:command.decisionId,sequence:command.sequence,kind:record(command.input)?.kind};
}
// Bound discovery separately from failed proposals. Replaying a continuation or
// submitting another invalid envelope cannot renew this allowance.
const maxRepairReads=16;
const diagnosticTools=new Set(["creation.tools.describe","creation.history.read","workspace.list","workspace.search","workspace.read"]);
function diagnosticRead(proposal:Proposal,command:MatchedCommand,output:Record<string,unknown>|undefined):string|undefined{
 const input=record(command.input),tool=command.tool;
 if(!input||!output||output.status==="denied")return;
 if(tool==="creation.tools.describe"){
  const id=record(input.tool)?.id,descriptor=record(output.descriptor),schema=record(descriptor?.input_schema);
  if(!schema||!Object.keys(schema).length||record(descriptor?.tool)?.id!==id)return;
  if(typeof id==="string"&&id!==tool&&diagnosticTools.has(id))return id;
  // If kind was missing, let the first valid schema identify the intended workflow once.
  if(id==="pipeline.execute"&&typeof input.pipeline_kind==="string"&&(proposal.kind===undefined||input.pipeline_kind===proposal.kind))return JSON.stringify([tool,id,proposal.kind]);
 }
 if(tool==="creation.history.read"){
  const page=record(output.event);
  if(input.event_sequence===proposal.sequence&&page?.sequence===proposal.sequence&&page.event_id===proposal.id&&
     page.offset===(input.offset??0)&&typeof page.text==="string"&&page.text.trim())return JSON.stringify([tool,proposal.id,page.offset]);
 }
 if(typeof input.root_id!=="string"||typeof input.path!=="string")return;
 const location=[tool,input.root_id,input.path];
 if(tool==="workspace.list"&&Array.isArray(output.items)&&output.items.length)return JSON.stringify([...location,input.cursor]);
 if(tool==="workspace.search"&&typeof input.query==="string"&&Array.isArray(output.matches)&&output.matches.length)return JSON.stringify([...location,input.query]);
 if(tool==="workspace.read"&&output.offset===(input.offset??0)&&typeof output.text==="string"&&output.text.trim())return JSON.stringify([...location,output.offset]);
}

/** A streaming projection of original journal events, independent of context compaction and continuations. */
export class CreationRecoveryTracker {
 #rateLimit: {stage:string; revision:number; sequence:number; attempt:number} & (
   {retryAt:number} | {retryAt:null; reason:"model_request_failed"|"context_compaction_failed"}
 ) | undefined;
 clearRateLimit(){this.#rateLimit=undefined;}
 rateLimit(stage:string, revision:number){
  return this.#rateLimit?.stage===stage && this.#rateLimit.revision===revision ? this.#rateLimit : undefined;
 }
 readonly #successes=new CreationSuccessRepetition();
 #chain:Chain|undefined;
 #formatCorrection:{stage:string;revision:number;failed_request:string}|undefined;
 readonly #decisions=new Map<string,string>();
 readonly #actions=new Map<string,string>();
 accept(event:CreationJournalEventV2):void{
  const match=this.#successes.accept(event);
  const p=event.payload;
  if((p.type==="model.retry" || p.type==="model.failure" || p.type==="context.compaction.failure") && p.rate_limit){
   const previous=this.rateLimit(event.stage,event.document_revision);
   // A terminal failure is itself durable, even if the host exits before
   // continuation.yield. Never let an inconsistent timestamp shorten a wait.
   this.#rateLimit={stage:event.stage,revision:event.document_revision,sequence:event.sequence,
    attempt:(previous?.attempt??0)+1,...(p.type==="model.retry" && p.rate_limit
      ? {retryAt:Math.max(Date.parse(p.rate_limit.retry_at),Date.parse(event.timestamp)+p.rate_limit.delay_ms)}
      : {retryAt:null,reason:p.type==="context.compaction.failure"?"context_compaction_failed":"model_request_failed"})};
  }else if(p.type==="model.retry"||p.type==="model.decision"||p.type==="model.failure"||
           p.type==="user.message"||p.type==="control.notice"&&p.restart_recovery===true){
   this.#rateLimit=undefined;
  }
  // A fresh host-owned user message or explicit Continue click starts one bounded episode.
  // Replay/resume, notices and compaction cannot renew it; actual task quotas
  // and unsettled operation ownership are enforced separately by the runner.
  if(p.type==="user.message"||p.type==="control.notice"&&p.restart_recovery===true){this.#formatCorrection=undefined;this.#chain=undefined;return;}
  if(p.type==="control.notice")this.#formatCorrection=undefined;
  if(p.type==="model.request"){
   const correction=this.#formatCorrection;this.#formatCorrection=undefined;
   const originalCorrection=correction?.stage===event.stage&&correction.revision===event.document_revision&&p.output_repair_for===correction.failed_request;
   if(this.#chain&&this.#chain.stage===event.stage&&this.#chain.revision===event.document_revision){
    if(!originalCorrection)this.#chain.attempts++;
    this.#chain.chargedRequest=originalCorrection?undefined:event.event_id;
   }
   else this.#chain=undefined;
   return;
  }
  if(p.type==="model.decision"){
   // A validated decision completes model recovery; later business calls are not retries of that response.
   if(this.#chain?.tool==="model"&&this.#chain.stage===event.stage&&this.#chain.revision===event.document_revision)this.#chain=undefined;
   this.#decisions.set(event.event_id,p.decision.type==="command"?p.decision.tool.id:"creation.application");
   if(this.#decisions.size>128)this.#decisions.delete(this.#decisions.keys().next().value!);
   return;
  }
  if(p.type==="action.intent"){
   this.#actions.set(p.operation_id,this.#decisions.get(p.decision_event_id)??"unknown");
   if(this.#actions.size>128)this.#actions.delete(this.#actions.keys().next().value!);
   return;
  }
  if(p.type==="application.receipt"){this.#chain=undefined;this.#formatCorrection=undefined;return;}
  if(p.type==="model.retry"){
   if(!this.#chain)this.#chain={stage:event.stage,revision:event.document_revision,tool:"model",attempts:0,retryable:true,failure_sequence:event.sequence};
   if(p.output_repair)this.#formatCorrection={stage:event.stage,revision:event.document_revision,failed_request:p.output_repair.feedback.failed_request_event_id};
   return;
  }
  if(p.type!=="action.observation"&&p.type!=="action.reconciliation")return;
  const tool=this.#actions.get(p.operation_id)??"unknown";
  const value=record(p.output),ownerRejected=(tool.startsWith("assets.")||tool.startsWith("resources."))&&unapplied(p.output)&&record(value?.rejection)!==undefined;
  const skillFailed=tool.startsWith("resources.skill.")&&["failed","unavailable"].includes(String(value?.state))&&Array.isArray(value?.issues);
  if(p.status==="failed"||p.status==="succeeded"&&(ownerRejected||skillFailed)){
   const current=this.#chain?.stage===event.stage&&this.#chain.revision===event.document_revision?this.#chain:undefined;
   const canRetry=retryable(p.output,tool);
   // Fixing a failed lookup cannot settle the original production request or
   // renew the read allowance. A terminal refusal must still stop immediately.
   if(!current?.proposal||!canRetry||!diagnosticTools.has(tool)){
    this.#chain={
     ...current,stage:event.stage,revision:event.document_revision,tool,attempts:current?.attempts??0,retryable:canRetry,failure_sequence:event.sequence,
     proposal:p.status==="failed"&&canRetry&&tool==="pipeline.execute"?rejectedProposal(match,value):undefined
    };
   }else this.#chain=current;
   this.#chain.chargedRequest=undefined;
  }else if(p.status==="succeeded"&&(!unapplied(p.output)||tool==="resources.author"&&authoredResource(p.output))&&this.#chain&&this.#chain.stage===event.stage&&(tool===this.#chain.tool&&tool!=="unknown"||downloadedMedia(p.output))){
   this.#chain=undefined;
  }else if(p.status==="succeeded"&&match&&tool===match.tool&&!unapplied(p.output)&&this.#chain?.proposal&&
    this.#chain.stage===event.stage&&this.#chain.revision===event.document_revision&&this.#chain.chargedRequest&&this.#chain.chargedRequest===match.requestId){
   const reads=this.#chain.reads??=new Set<string>();
   const key=reads.size<maxRepairReads?diagnosticRead(this.#chain.proposal,match,value):undefined;
   // Discount only this exact request. The failed proposal remains unresolved
   // and the runner still charges the actual model, tool and time budgets.
   if(key&&!reads.has(key)){reads.add(key);this.#chain.attempts--;}
   this.#chain.chargedRequest=undefined;
  }
  if(p.status==="succeeded"||p.status==="failed")this.#actions.delete(p.operation_id);
 }
 snapshot(stage:string,revision:number,maxRetries:number){
  const chain=this.#chain?.stage===stage&&this.#chain.revision===revision?this.#chain:undefined;
  const forbidden=chain&&!chain.retryable;
  const exhausted=chain&&chain.attempts>=maxRetries;
  const repeated=this.#successes.snapshot(stage,revision,maxRetries);
  const format_correction_available=maxRetries>0&&!forbidden&&!repeated.blocked&&this.#formatCorrection?.stage===stage&&this.#formatCorrection.revision===revision&&(!chain||chain.attempts<=maxRetries);
  if(!forbidden&&!exhausted&&repeated.blocked)return {attempts:repeated.attempts,failure_sequence:repeated.sequence,blocked:true,reason:"repeated_success_no_progress" as const,format_correction_available:false};
  return{attempts:chain?.attempts??0,failure_sequence:chain?.failure_sequence??-1,blocked:Boolean(forbidden||exhausted),reason:forbidden?"recovery_not_allowed" as const:exhausted?"recovery_exhausted" as const:undefined,format_correction_available};
 }
}

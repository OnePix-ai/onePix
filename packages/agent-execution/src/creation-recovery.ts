import {creationOperationOutcome} from "./creation-operation-outcome.js";
import type {CreationJournalEventV2} from "@onepix/agent-contracts";
import {CreationSuccessRepetition} from "./creation-success-repetition.js";

type Chain={stage:string;revision:number;tool:string;attempts:number;retryable:boolean;failure_sequence:number};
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

/** A streaming projection of original journal events, independent of context compaction and continuations. */
export class CreationRecoveryTracker {
 readonly #successes=new CreationSuccessRepetition();
 #chain:Chain|undefined;
 #formatCorrection:{stage:string;revision:number;failed_request:string}|undefined;
 readonly #decisions=new Map<string,string>();
 readonly #actions=new Map<string,string>();
 accept(event:CreationJournalEventV2):void{
  this.#successes.accept(event);
  const p=event.payload;
  // A fresh host-owned user message or explicit Continue click starts one bounded episode.
  // Replay/resume, notices and compaction cannot renew it; actual task quotas
  // and unsettled operation ownership are enforced separately by the runner.
  if(p.type==="user.message"||p.type==="control.notice"&&p.restart_recovery===true){this.#formatCorrection=undefined;this.#chain=undefined;return;}
  if(p.type==="control.notice")this.#formatCorrection=undefined;
  if(p.type==="model.request"){
   const correction=this.#formatCorrection;this.#formatCorrection=undefined;
   const originalCorrection=correction?.stage===event.stage&&correction.revision===event.document_revision&&p.output_repair_for===correction.failed_request;
   if(this.#chain&&this.#chain.stage===event.stage&&this.#chain.revision===event.document_revision){if(!originalCorrection)this.#chain.attempts++;}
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
   if(!this.#chain||this.#chain.stage!==event.stage||this.#chain.revision!==event.document_revision)this.#chain={stage:event.stage,revision:event.document_revision,tool,attempts:0,retryable:retryable(p.output,tool),failure_sequence:event.sequence};
   else{this.#chain.tool=tool;this.#chain.retryable=retryable(p.output,tool);this.#chain.failure_sequence=event.sequence;}
  }else if(p.status==="succeeded"&&(!unapplied(p.output)||tool==="resources.author"&&authoredResource(p.output))&&this.#chain&&this.#chain.stage===event.stage&&(tool===this.#chain.tool&&tool!=="unknown"||downloadedMedia(p.output))){
   this.#chain=undefined;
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

import {createHash} from "node:crypto";
import {creationJournalEventSchema,type CreationJournalEventV2,type CreationPlanningAttemptV2} from "@onepix/agent-contracts";
import type {TaskSessionGenerateRequestV1} from "@onepix/contracts";
import {canonicalJson} from "@onepix/agent-planning";
import type {TaskSessionId} from "@onepix/domain";
import type {DesktopCreationEntry} from "./creation-entry.js";
import type {TaskSessionPlanningResult} from "./service.js";

type Observation = CreationJournalEventV2 & {payload:Extract<CreationJournalEventV2["payload"],{type:"planning.observation"}>};
const eventId=(operation:string)=>`planning_feedback_${createHash("sha256").update(operation).digest("hex").slice(0,40)}`;
export function seriesPlanningRetryOperationId(event:Pick<CreationJournalEventV2,"task_session_id"|"event_id">):string {
  const digest=createHash("sha256").update(JSON.stringify(["series-planning-retry",event.task_session_id,event.event_id])).digest("hex");
  return `task_session_operation_${digest.slice(0,26)}`;
}

export async function retainedPlanningFeedback(entry:DesktopCreationEntry,id:TaskSessionId,operation:string):Promise<Observation|undefined>{
  let found:Observation|undefined;
  await entry.journal.visit(id,event=>{if(event.event_id===eventId(operation)&&event.payload.type==="planning.observation")found=event as Observation;});
  return found;
}

/** A terminal original request can be read again; it is never authority for another dispatch. */
export function assertOriginalPlanningFeedback(event:Observation,attempt:CreationPlanningAttemptV2,request:TaskSessionGenerateRequestV1,result:TaskSessionPlanningResult):void{
  if(event.task_session_id!==request.task_session_id||attempt.task_session_id!==request.task_session_id||attempt.operation_id!==request.idempotency_key||event.payload.operation_id!==attempt.operation_id||
    event.document_revision!==attempt.document.revision||event.payload.agent_session_id!==result.agent_session_id||result.status!=="failed"||
    !result.original_generate||canonicalJson(result.original_generate)!==canonicalJson(request)||!result.error?.diagnostic||
    result.error.code!==event.payload.code||result.error.retryable!==event.payload.retryable||canonicalJson(result.error.diagnostic)!==canonicalJson(event.payload.diagnostic))throw Error("creation_plan_feedback_identity_conflict");
}

/** Retain finite rejected-plan facts before any creator call, under the exact original planning proof. */
export async function retainPlanningFeedback(input:{
  entry:DesktopCreationEntry;attempt:CreationPlanningAttemptV2;request:TaskSessionGenerateRequestV1;result:TaskSessionPlanningResult;
  check:()=>Promise<void>;signal:AbortSignal;now:()=>Date;
}):Promise<{event:Observation;respond:boolean}|undefined>{
  const {entry,attempt,request,result,signal}=input;
  const error=result.error,diagnostic=error?.diagnostic;
  if(result.status!=="failed"||!error||!diagnostic||!["context_assembly","model_planning","plan_validation"].includes(diagnostic.stage))return;
  if(!result.original_generate||canonicalJson(result.original_generate)!==canonicalJson(request))throw Error("creation_plan_feedback_identity_conflict");
  signal.throwIfAborted();await input.check();
  const state=await entry.sessions.get(request.task_session_id),head=await entry.journal.readHead(request.task_session_id);
  if(!state||state.session.phase!=="working"||state.session.execution_policy.mode!=="plan_review"||state.session.execution_policy.approved_plan_revision!==null||state.session.pending_review||state.document.id!==attempt.document.id||state.document.revision!==attempt.document.revision)return;
  let user:CreationJournalEventV2|undefined;
  await entry.journal.visit(request.task_session_id,event=>{if(event.payload.type==="user.message")user=event;});
  if(!user||!await entry.planningJournalCurrent(request.task_session_id,attempt.journal_revision))return;
  const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:request.task_session_id,event_id:eventId(attempt.operation_id),sequence:head?.event_count??0,
    timestamp:input.now().toISOString(),document_revision:state.document.revision,stage:state.session.current_stage,
    payload:{type:"planning.observation",operation_id:attempt.operation_id,agent_session_id:result.agent_session_id,user_message_event_id:user.event_id,diagnostic,code:error.code,retryable:error.retryable}}) as Observation;
  signal.throwIfAborted();await input.check();
  const saved=await entry.journal.append(event,head?.revision??null);
  return {event:saved.event as Observation,respond:saved.appended};
}

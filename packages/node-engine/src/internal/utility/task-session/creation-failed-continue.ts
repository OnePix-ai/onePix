import {taskSessionCreationContinueRequestSchema} from "@onepix/contracts";
import {canonicalCreationValue,creationOperationOutcomeSchema} from "@onepix/application";
import {reduceCreationJournal,type CreationJournalEventV2,type CreationJournalStore,type CreationJournalHeadV2} from "@onepix/agent-contracts";
import type {DesktopCreationEntry} from "./creation-entry.js";
import {intentDigest} from "./creation-intent.js";

type Owner=Pick<DesktopCreationEntry,"admissions"|"originalAdmission"|"lookup"|"dependencies">&{
 sessions:Pick<DesktopCreationEntry["sessions"],"get">;journal:Pick<CreationJournalStore,"readHead"|"visit">;
};
type Grant={event_id:string;type:"user.message"|"control.notice";text:string};
const same=(left:unknown,right:unknown)=>canonicalCreationValue(left)===canonicalCreationValue(right);
/** Explicit model progression after a known native failure. This never resumes that native run. */
export async function failedCreationContinue(entry:Owner,id:string,grant:Grant,signal?:AbortSignal) {
 if(grant.type!=="control.notice"||!entry.journal.visit)return;
 signal?.throwIfAborted();
 const state=await entry.sessions.get(id),head=await entry.journal.readHead(id),cursor=head?.continuation;
 if(!state||state.session.phase!=="working"||state.session.pending_review||!head||cursor?.status!=="finished"||
    cursor.active_request||cursor.active_decision||cursor.active_action||cursor.active_compaction||cursor.unknown_compaction||cursor.conversation||cursor.phase_feedback)return;
 const events:CreationJournalEventV2[]=[];
 await entry.journal.visit(id,event=>{if(events.length>=10000)throw Error("context_limit");events.push(event);});
 const currentGrant=events.at(-1);
 if(!currentGrant||currentGrant.event_id!==grant.event_id||currentGrant.payload.type!=="control.notice"||currentGrant.payload.text!==grant.text)return;
 const finish=events.findLast(event=>event.payload.type==="continuation.finish"&&event.payload.continuation_id===cursor.continuation_id);
 if(finish?.payload.type!=="continuation.finish"||finish.payload.reason!=="failed"||finish.document_revision!==state.document.revision||finish.stage!==state.session.current_stage)return;
 const controls=events.filter(event=>event.sequence>finish.sequence);
 for(const event of controls){
  if(event.payload.type!=="control.notice"||!event.payload.text.startsWith("Continue creation: ")||event.payload.text.length>2048)return;
  let raw:unknown;try{raw=JSON.parse(event.payload.text.slice("Continue creation: ".length));}catch{return;}
  const parsed=taskSessionCreationContinueRequestSchema.safeParse(raw);if(!parsed.success)return;
  const request=parsed.data;
  if(event.payload.text!==`Continue creation: ${canonicalCreationValue(request)}`||event.event_id!==`control_${intentDigest(request.operation_id)}`||
     request.task_session_id!==id||event.task_session_id!==id||request.document_revision!==state.document.revision||
     event.document_revision!==request.document_revision||event.stage!==state.session.current_stage||request.expected_revision>state.revision||event.timestamp<finish.timestamp)return;
 }
 const response=events.find(event=>event.sequence===finish.sequence-1),observation=events.find(event=>event.sequence===finish.sequence-2);
 if(response?.payload.type!=="assistant.response"||response.payload.continuation_id!==cursor.continuation_id||response.payload.conversation_id!==undefined||response.payload.verified_previews.length||
    observation?.payload.type!=="action.observation"||observation.payload.continuation_id!==cursor.continuation_id||observation.payload.conversation_id!==undefined||observation.payload.status!=="failed")return;
 const observed=observation.payload,responsePayload=response.payload;
 const action=events.find(event=>event.event_id===observed.action_event_id),decision=events.find(event=>event.event_id===responsePayload.decision_event_id);
 if(action?.payload.type!=="action.intent"||action.payload.conversation_id!==undefined||action.payload.operation_id!==observed.operation_id||
    action.payload.decision_event_id!==decision?.event_id||action.payload.continuation_id!==cursor.continuation_id||
    decision?.payload.type!=="model.decision"||decision.payload.conversation_id!==undefined||decision.payload.continuation_id!==cursor.continuation_id||
    decision.payload.decision.type!=="command"||decision.payload.decision.tool.id!=="pipeline.execute"||decision.payload.decision.tool.version!=="1.0.0")return;
 const actionPayload=action.payload,command=decision.payload.decision;
 if(command.type!=="command")return;
 const eventId=(kind:string)=>`native_completion_${intentDigest([action.event_id,kind]).slice(0,40)}`;
 if(observation.event_id!==eventId("observation")||response.event_id!==eventId("response")||finish.event_id!==eventId("finish")||
    decision.sequence>=action.sequence||action.sequence>=observation.sequence||
    [decision,observation,response].some(event=>event.stage!==action.stage||event.document_revision!==action.document_revision))return;
 const admission=await entry.admissions.get(actionPayload.operation_id),operation=state.operations.find(row=>row.id===actionPayload.operation_id);
 if(!admission||admission.task_session_id!==id||admission.source.kind!=="stage"||"kind"in admission.request||
    !["standard","asset-based","short-drama"].includes(admission.request.pipeline_id)||!operation?.dispatched_at||operation.cancel_requested_at||
    operation.status!=="failed"||operation.outcome?.status!=="failed"||operation.outcome.error?.retryable!==false||
    !same(operation.outcome,observed.output)||state.operations.some(row=>["prepared","running","dispatched","unknown"].includes(row.status)||row.status==="cancelled"&&row.dispatched_at!==undefined&&!["succeeded","failed","cancelled"].includes((row.late_outcome??row.outcome)?.status??"unknown")||
     row.provider_calls?.some(call=>call.status==="unknown"||call.status==="dispatched")))return;
 const source=admission.source,phase=state.production_phase,plan=phase?.production;
 if(source.continuation_id!==cursor.continuation_id||source.action_event_id!==action.event_id||source.decision_event_id!==decision.event_id||
    source.action_digest!==intentDigest(action)||source.decision_digest!==intentDigest(decision)||source.command_input_digest!==intentDigest(command.input)||
    !phase||!plan||phase.proof.pipeline_operation_id!==operation.id||phase.proof.task_id!==admission.task_id||
    phase.proof.original_document_revision!==admission.document.revision||phase.proof.request_digest!==admission.input_digest||
    plan.request_digest!==admission.input_digest||plan.phase_id!==phase.proof.phase_id||plan.checkpoint_digest!==phase.proof.checkpoint_digest||
    phase.review.document_revision!==state.document.revision||plan.work.id!==state.document.id||plan.work.revision!==state.document.revision||
    plan.work.digest!==intentDigest(state.document)||!same(plan.document,state.document)||
    !state.session.confirmations.some(review=>review.id===phase.review.id&&review.stage===phase.review.stage&&review.document_revision===state.document.revision))return;
 if(events.some(event=>event.sequence>action.sequence&&event.payload.type==="control.notice"&&event.payload.text==="The user cancelled future progression."))return;
 const original=await entry.originalAdmission(admission.task_id),run=await entry.dependencies.tasks.loadRun(admission.task_id);
 if(!original||!same(original,admission)||run?.status!=="failed"||run.origin?.kind!=="creation"||run.origin.operation_id!==operation.id||run.origin.task_session_id!==id||
    run.error?.retryable!==false||run.error.code!==operation.outcome.error.code)return;
 const result=creationOperationOutcomeSchema.parse(await entry.lookup(admission));
 if(result.status!=="failed"||!same(result,operation.outcome))return;
 signal?.throwIfAborted();
 if(!same(await entry.sessions.get(id),state)||(await entry.journal.readHead(id))?.revision!==head.revision)return;
 return{state,head,cursor,admission};
}

/** The new stage must remain under the very same explicit successor and original work. */
export async function failedContinueExecutionRoot(entry:Owner,id:string,continuationId:string,previousOperationId:string,signal?:AbortSignal) {
 if(!entry.journal.visit)return;
 const state=await entry.sessions.get(id),head=await entry.journal.readHead(id),cursor=head?.continuation;
 if(!state||!head||cursor?.status!=="active"||cursor.continuation_id!==continuationId||!cursor.active_action||cursor.active_request||cursor.active_compaction||cursor.unknown_compaction||cursor.conversation||cursor.phase_feedback)return;
 const events:CreationJournalEventV2[]=[];
 await entry.journal.visit(id,event=>{if(events.length>=10000)throw Error("context_limit");events.push(event);});
 const start=events.find(event=>event.payload.type==="continuation.start"&&event.payload.continuation_id===continuationId);
 if(start?.payload.type!=="continuation.start"||!start.payload.quota_from_continuation_id)return;
 const prefix=events.filter(event=>event.sequence<start.sequence),control=prefix.at(-1);
 if(control?.payload.type!=="control.notice"||start.event_id!==`failed_continue_${intentDigest(control.event_id).slice(0,40)}`)return;
 const prefixHead=prefix.reduce((current,event)=>reduceCreationJournal(current,event),undefined as CreationJournalHeadV2|undefined);
 if(!prefixHead||prefixHead.continuation?.continuation_id!==start.payload.quota_from_continuation_id)return;
 const historical:Owner={
  sessions:entry.sessions,admissions:entry.admissions,dependencies:entry.dependencies,
  originalAdmission:entry.originalAdmission.bind(entry),lookup:entry.lookup.bind(entry),
  journal:{readHead:async()=>prefixHead,visit:async(_id,visit)=>{for(const event of prefix)visit(event);}},
 };
 const proof=await failedCreationContinue(historical,id,{event_id:control.event_id,type:"control.notice",text:control.payload.text},signal);
 if(!proof||proof.state.production_phase?.proof.pipeline_operation_id!==previousOperationId||!same(proof.state,state))return;
 signal?.throwIfAborted();
 if(!same(await entry.sessions.get(id),state)||(await entry.journal.readHead(id))?.revision!==head.revision)return;
 const production=proof.state.production_phase?.production;
 if(!production)return;
 return{previous_operation_id:previousOperationId,original:proof.admission,production};
}

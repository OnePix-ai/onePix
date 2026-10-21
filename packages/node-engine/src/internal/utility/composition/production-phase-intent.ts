import type {CreationAdmissionV2,CreationJournalEventV2,CreationJournalHeadV2} from "@onepix/agent-contracts";
import type {CreationStateV2} from "@onepix/application";
import {compositionDigest} from "../media/creation-composition-authority.js";
/** A retained feedback ID alone never waives a later user/control boundary. */
export function assertProductionPhaseIntent(parent:CreationAdmissionV2,state:CreationStateV2,events:readonly CreationJournalEventV2[],head:CreationJournalHeadV2|undefined):void{
 if(parent.source.kind!=="stage"){
  if((head?.revision??null)!==parent.intent_journal_revision){
   const boundary=parent.intent_journal_revision??0,remaining=events.filter(event=>event.sequence>=boundary),terminal=state.operations.some(operation=>operation.id===parent.operation_id&&operation.status==="succeeded");
   if(!terminal||!head||head.revision!==head.event_count||remaining.length!==head.event_count-boundary||remaining.some((event,index)=>event.sequence!==boundary+index||!["user.production_assessment","user.series_assessment"].includes(event.payload.type)))throw Error("production_phase_unconsumed_intent");
  }
  return;
 }
 const source=parent.source,phase=state.production_phase,action=events.find(event=>event.event_id===source.action_event_id),decision=events.find(event=>event.event_id===source.decision_event_id);
 if(!phase||!action||!decision||compositionDigest(action)!==source.action_digest||compositionDigest(decision)!==source.decision_digest)throw Error("production_phase_original_action_changed");
 if(head?.continuation?.phase_feedback||head?.continuation?.conversation)throw Error("production_phase_unconsumed_intent");
 for(const event of events.filter(event=>event.sequence>action.sequence&&(event.payload.type==="user.message"||event.payload.type==="control.notice"))){
  if(event.payload.type!=="user.message")throw Error("production_phase_unconsumed_intent");
  const conversation=events.find(value=>value.payload.type==="conversation.start"&&value.payload.binding.message_event_id===event.event_id);
  if(conversation?.payload.type==="conversation.start"){
   const p=conversation.payload,b=p.binding,outer=b.outer_action;
   const finish=events.find(value=>value.payload.type==="conversation.finish"&&value.payload.conversation_id===p.conversation_id&&value.payload.continuation_id===source.continuation_id&&value.sequence>conversation.sequence);
   const response=finish&&events.findLast(value=>value.payload.type==="assistant.response"&&value.payload.conversation_id===p.conversation_id&&value.sequence<finish.sequence);
   const responsePayload=response?.payload;
   const reply=responsePayload?.type==="assistant.response"&&events.find(value=>value.event_id===responsePayload.decision_event_id);
   const replyPayload=reply&&reply.payload;
   const modelRequest=replyPayload&&replyPayload.type==="model.decision"&&events.find(value=>value.event_id===replyPayload.request_event_id);
   const knownWork=conversation.document_revision===state.document.revision?compositionDigest(state.document):conversation.document_revision===phase.proof.prepared_document_revision?phase.proof.prepared_document_digest:phase.derivations?.find(row=>row.proof.to.revision===conversation.document_revision)?.proof.to.digest;
   if(!outer||outer.event_id!==action.event_id||outer.operation_id!==parent.operation_id||outer.digest!==compositionDigest(action)||b.model_digest!==source.model_digest||b.message_sequence!==event.sequence||b.message_digest!==compositionDigest(event)||b.work_digest!==knownWork||b.phase!=="awaiting_review"||conversation.stage!==phase.review.stage||conversation.sequence<=event.sequence||p.continuation_id!==source.continuation_id||!finish||finish.payload.type!=="conversation.finish"||finish.payload.resume_work||finish.document_revision!==conversation.document_revision||!response||response.document_revision!==conversation.document_revision||!reply||reply.payload.type!=="model.decision"||reply.payload.decision.type!=="reply"||reply.payload.conversation_id!==p.conversation_id||reply.payload.continuation_id!==source.continuation_id||!modelRequest||modelRequest.payload.type!=="model.request"||modelRequest.payload.conversation_id!==p.conversation_id||modelRequest.payload.continuation_id!==source.continuation_id||modelRequest.sequence<=conversation.sequence||reply.sequence<=modelRequest.sequence||response.sequence<=reply.sequence)throw Error("production_phase_unconsumed_intent");
   for(const nested of events.filter(value=>value.sequence>conversation.sequence&&value.sequence<finish.sequence&&value.payload.type==="action.intent"&&value.payload.conversation_id===p.conversation_id)){
    if(nested.payload.type!=="action.intent")continue;
    const operation=nested.payload.operation_id;
    const observed=events.findLast(value=>value.payload.type==="action.observation"&&value.payload.conversation_id===p.conversation_id&&value.payload.action_event_id===nested.event_id&&value.payload.operation_id===operation&&value.sequence<finish.sequence);
    if(!observed||observed.payload.type!=="action.observation"||!["succeeded","failed"].includes(observed.payload.status))throw Error("production_phase_unconsumed_intent");
   }
   continue;
  }
  const requests=events.filter(request=>request.payload.type==="phase.feedback.request"&&request.payload.binding.feedback.event_id===event.event_id);
  if(requests.length!==1)throw Error("production_phase_unconsumed_intent");
  const request=requests[0]!;if(request.payload.type!=="phase.feedback.request")throw Error("production_phase_unconsumed_intent");
  const binding=request.payload.binding;
  if(binding.feedback.sequence!==event.sequence||binding.feedback.digest!==compositionDigest(event)||binding.operation_id!==parent.operation_id||binding.action_event_id!==action.event_id||binding.phase_id!==phase.proof.phase_id||binding.phase_proof_digest!==compositionDigest(phase.proof)||request.sequence<=event.sequence||request.payload.continuation_id!==source.continuation_id)throw Error("production_phase_unconsumed_intent");
  const response=events.find(value=>value.sequence>request.sequence&&(value.payload.type==="phase.feedback.response"||value.payload.type==="phase.feedback.failure")&&value.payload.request_event_id===request.event_id&&value.payload.continuation_id===source.continuation_id);
  if(!response)throw Error("production_phase_unconsumed_intent");
  if(response.payload.type==="phase.feedback.failure")continue;
  if(response.payload.type!=="phase.feedback.response")throw Error("production_phase_unconsumed_intent");
  const decisionId=response.payload.decision_event_id;
  const reply=events.find(value=>value.event_id===decisionId);
  if(!reply||reply.payload.type!=="phase.feedback.decision"||reply.payload.request_event_id!==request.event_id||reply.sequence<=request.sequence||reply.sequence>=response.sequence)throw Error("production_phase_unconsumed_intent");
  if(reply.payload.decision.type==="reply")continue;
  const application=events.find(value=>value.payload.type==="phase.feedback.application"&&value.payload.request_event_id===request.event_id&&value.payload.decision_event_id===reply.event_id);
  if(!application||application.payload.type!=="phase.feedback.application")throw Error("production_phase_unconsumed_intent");
  const operationId=application.payload.operation_id,derived=phase.derivations?.find(value=>value.proof.operation_id===operationId&&value.proof.feedback_event_id===event.event_id),receipt=state.receipts.find(value=>value.operation_id===operationId);
  const observed=events.find(value=>value.payload.type==="phase.feedback.observation"&&value.payload.request_event_id===request.event_id&&value.payload.operation_id===operationId&&value.payload.status==="succeeded"&&value.payload.receipt_revision===receipt?.revision&&value.sequence<response.sequence);
  if(!derived||!receipt||!observed||derived.receipt_revision!==receipt.revision||receipt.document_revision!==response.document_revision)throw Error("production_phase_unconsumed_intent");
 }
}

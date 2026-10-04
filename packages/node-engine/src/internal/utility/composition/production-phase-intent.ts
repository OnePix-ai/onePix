import type {CreationAdmissionV1,CreationJournalEventV1,CreationJournalHeadV1} from "@onepix/agent-contracts";
import type {CreationStateV1} from "@onepix/application";
import {compositionDigest} from "../media/creation-composition-authority.js";
/** A retained feedback ID alone never waives a later user/control boundary. */
export function assertProductionPhaseIntent(parent:CreationAdmissionV1,state:CreationStateV1,events:readonly CreationJournalEventV1[],head:CreationJournalHeadV1|undefined):void{
 if(parent.source.kind!=="stage"){
  if((head?.revision??null)!==parent.intent_journal_revision)throw Error("production_phase_unconsumed_intent");
  return;
 }
 const source=parent.source,phase=state.production_phase,action=events.find(event=>event.event_id===source.action_event_id),decision=events.find(event=>event.event_id===source.decision_event_id);
 if(!phase||!action||!decision||compositionDigest(action)!==source.action_digest||compositionDigest(decision)!==source.decision_digest)throw Error("production_phase_original_action_changed");
 if(head?.continuation?.phase_feedback)throw Error("production_phase_unconsumed_intent");
 for(const event of events.filter(event=>event.sequence>action.sequence&&(event.payload.type==="user.message"||event.payload.type==="control.notice"))){
  if(event.payload.type!=="user.message")throw Error("production_phase_unconsumed_intent");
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

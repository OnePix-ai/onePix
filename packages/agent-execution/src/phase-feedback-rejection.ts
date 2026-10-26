import {creationJournalEventSchema,type CreationJournalStore,type PhaseFeedbackBinding} from "@onepix/agent-contracts";
import {canonicalCreationValue,type CreationSessionService,type ProductionProjectionViolationReason} from "@onepix/application";
import type {TaskSessionId} from "@onepix/domain";

/** A trusted host may raise this only after an authenticated, pure pre-effect check. */
export class CreationPhaseFeedbackRejection extends Error {
  constructor(readonly reason:ProductionProjectionViolationReason) {
    const correction=reason==="production_plan_target_expansion_denied"?"Preserve the original work, shot, clip, cue and track identities, including explicit blank recipe title/caption values; do not add visible titles or captions that were not requested.":reason==="production_plan_candidate_pins_changed"?"Preserve the prepared candidate pins and labelled preview sources; final motion requirements do not require deleting preview evidence.":"Preserve the original output, locked work, resource and continuity pins, and use only the admitted feedback remedies.";
    super(`The proposed edit was not applied. ${correction}`);
    this.name="CreationPhaseFeedbackRejection";
  }
}
const same=(left:unknown,right:unknown)=>canonicalCreationValue(left)===canonicalCreationValue(right);
async function digest(value:unknown) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalCreationValue(value))))].map(byte=>byte.toString(16).padStart(2,"0")).join("");
}
/** The caller already authenticated the original immutable owner and rejected proposal. */
export async function recordPhaseFeedbackRejection(input:{
  journal:CreationJournalStore;sessions:Pick<CreationSessionService,"get">;clock:{now():Date};
  task_session_id:TaskSessionId;continuation_id:string;request_event_id:string;decision_event_id:string;
  operation_id?:string;expected_head_revision?:number;binding:PhaseFeedbackBinding;rejection:CreationPhaseFeedbackRejection;signal:AbortSignal;
}) {
  const fence=async()=>{
    input.signal.throwIfAborted();
    const state=await input.sessions.get(input.task_session_id),head=await input.journal.readHead(input.task_session_id);
    const cursor=head?.continuation,slot=cursor?.phase_feedback;
    if(!state||!head||!cursor||cursor.status!=="active"||cursor.continuation_id!==input.continuation_id||cursor.active_request||cursor.active_compaction||cursor.unknown_compaction||cursor.conversation||
        cursor.active_action?.event_id!==input.binding.action_event_id||cursor.active_action.operation_id!==input.binding.operation_id||
        !slot||slot.request_event_id!==input.request_event_id||slot.decision?.event_id!==input.decision_event_id||(input.operation_id===undefined?slot.application!==undefined:slot.application?.operation_id!==input.operation_id)||
        !(input.operation_id===undefined?["decided","failed"]:["applying","unknown","failed"]).includes(slot.status)||!same(slot.binding,input.binding)||state.session.phase!=="awaiting_review"||
        state.session.pending_review?.id!==input.binding.review_id||state.document.revision!==input.binding.work.revision||await digest(state.document)!==input.binding.work.digest)throw Error("phase_feedback_rejection_binding_changed");
    return {head,slot,state};
  };
  const append=async(type:"observation"|"failure"|"response")=>{
    const {head,state}=await fence();
    const payload=type==="observation"
      ? {type:"phase.feedback.observation" as const,continuation_id:input.continuation_id,request_event_id:input.request_event_id,operation_id:input.operation_id!,status:"failed" as const,message:input.rejection.reason}
      : type==="failure"?{type:"phase.feedback.failure" as const,continuation_id:input.continuation_id,request_event_id:input.request_event_id,decision_event_id:input.decision_event_id,message:input.rejection.reason}
      : {type:"phase.feedback.response" as const,continuation_id:input.continuation_id,request_event_id:input.request_event_id,decision_event_id:input.decision_event_id,text:input.rejection.message,verified_previews:[]};
    const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:input.task_session_id,
      event_id:`feedback_rejection_${type}_${(await digest([input.operation_id??input.binding.operation_id,input.request_event_id,input.decision_event_id])).slice(0,40)}`,
      sequence:head.event_count,timestamp:input.clock.now().toISOString(),document_revision:state.document.revision,stage:"rough_cut",payload});
    if(!same(await input.sessions.get(input.task_session_id),state))throw Error("phase_feedback_rejection_binding_changed");
    input.signal.throwIfAborted();
    return input.journal.append(event,head.revision);
  };
  const {slot,head}=await fence();
  if(input.expected_head_revision!==undefined&&head.revision!==input.expected_head_revision)throw Error("phase_feedback_rejection_binding_changed");
  if(slot.status!=="failed")await append(input.operation_id===undefined?"failure":"observation");
  // UNKNOWN active-time reservations remain conservatively charged and retained.
  await append("response");
}

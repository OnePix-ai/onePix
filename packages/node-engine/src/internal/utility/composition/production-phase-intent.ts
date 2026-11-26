import {taskSessionCreationContinueRequestSchema} from "@onepix/contracts";
import {approvedContinueRecoveryPrefixLength,isCreationApprovalHandoffEvent,type CreationAdmissionV2,type CreationJournalEventV2,type CreationJournalHeadV2} from "@onepix/agent-contracts";
import {canonicalCreationValue,ProductionProjectionViolation,type CreationStateV2} from "@onepix/application";
import {compositionDigest} from "../media/creation-composition-authority.js";
/** Only the exact host command at the original phase confirmation is consumed.
 * Later/current intents remain independent fences; prose is never an authority. */
function confirmedContinue(parent:CreationAdmissionV2,state:CreationStateV2,event:CreationJournalEventV2,events:readonly CreationJournalEventV2[],head:CreationJournalHeadV2|undefined){
 const phase=state.production_phase,cursor=head?.continuation,payload=event.payload;
 const terminal=state.operations?.some(value=>value.id===parent.operation_id&&value.status==="succeeded"&&value.outcome?.status==="succeeded");
 const originalCursor=parent.source.kind==="stage"&&cursor?.continuation_id===parent.source.continuation_id&&(cursor.status==="active"&&cursor.active_action?.event_id===parent.source.action_event_id&&cursor.active_action.operation_id===parent.operation_id&&cursor.active_decision?.event_id===parent.source.decision_event_id||cursor.status==="finished"&&terminal);
 if(parent.source.kind!=="stage"||!phase||state.session.pending_review||payload.type!=="control.notice"||payload.text.length>2048||!payload.text.startsWith("Continue creation: ")||
    !originalCursor||cursor?.active_request||cursor?.active_compaction||cursor?.unknown_compaction||cursor?.conversation||cursor?.phase_feedback)return false;
 let raw:unknown;try{raw=JSON.parse(payload.text.slice("Continue creation: ".length));}catch{return false;}
 const parsed=taskSessionCreationContinueRequestSchema.safeParse(raw);if(!parsed.success)return false;const request=parsed.data;
 if(payload.text!==`Continue creation: ${canonicalCreationValue(request)}`||event.event_id!==`control_${compositionDigest(request.operation_id)}`||request.task_session_id!==parent.task_session_id||event.task_session_id!==parent.task_session_id||request.document_revision!==state.document.revision||event.document_revision!==request.document_revision||phase.review.document_revision!==request.document_revision||event.stage!==state.session.current_stage||request.expected_revision>state.revision)return false;
 const confirmation=state.session.confirmations.find(value=>sameReview(value,phase.review));
 if(!confirmation||event.timestamp<confirmation.confirmed_at)return false;
 const receipt=state.receipts.find(value=>value.revision===request.expected_revision&&value.document_revision===request.document_revision&&value.command_identity===compositionDigest({kind:"confirm_review",task_session_id:parent.task_session_id,operation_id:value.operation_id,stage:phase.review.stage,document_revision:request.document_revision}));
 return !!receipt&&events.filter(value=>value.payload.type==="control.notice"&&value.payload.text===payload.text).length===1;
}
const sameReview=(a:unknown,b:unknown)=>{if(!a||typeof a!=="object")return false;const {confirmed_at:_confirmed,...review}=a as Record<string,unknown>;return canonicalCreationValue(review)===canonicalCreationValue(b);};

function approvedDramaCheckpointContinue(parent:CreationAdmissionV2,state:CreationStateV2,event:CreationJournalEventV2){
 const phase=state.production_phase,payload=event.payload;
 if(parent.source.kind!=="approved_plan"||"kind"in parent.request||parent.request.pipeline_id!=="short-drama"||
    !phase?.checkpoint||phase.proof.pipeline_operation_id!==parent.operation_id||phase.proof.task_id!==parent.task_id||
    phase.proof.request_digest!==parent.input_digest||phase.proof.original_document_revision!==parent.input_revision||
    payload.type!=="control.notice"||payload.text.length>2048||!payload.text.startsWith("Continue creation: "))return false;
 let value:unknown;try{value=JSON.parse(payload.text.slice("Continue creation: ".length));}catch{return false;}
 const parsed=taskSessionCreationContinueRequestSchema.safeParse(value);if(!parsed.success)return false;
 const request=parsed.data,operation=state.operations.find(row=>row.id===parent.operation_id);
 const approval=state.receipts.find(row=>row.operation_id===`approve_${compositionDigest(parent.operation_id)}`&&row.document_revision===parent.input_revision);
 return !!operation?.dispatched_at&&!operation.cancel_requested_at&&!!approval&&event.timestamp>=operation.dispatched_at&&event.timestamp<=phase.checkpoint.updated_at&&
   request.expected_revision>=approval.revision&&request.expected_revision<=state.revision&&
   request.task_session_id===parent.task_session_id&&event.task_session_id===parent.task_session_id&&
   request.document_revision===parent.input_revision&&event.document_revision===parent.input_revision&&event.stage===operation.stage&&
   event.event_id===`control_${compositionDigest(request.operation_id)}`&&payload.text===`Continue creation: ${canonicalCreationValue(request)}`;
}
/** A local handoff records an existing native operation without creating a new model intent. */
function originalLocalDramaResume(parent:CreationAdmissionV2,state:CreationStateV2,event:CreationJournalEventV2){
 const payload=event.payload,phase=state.production_phase;
 if(payload.type!=="local.production.resume.accepted"||(parent.source.kind!=="approved_plan"&&parent.source.kind!=="direct")||
    "kind" in parent.request||parent.request.pipeline_id!=="short-drama"||!phase?.production||
    event.task_session_id!==parent.task_session_id||payload.task_id!==parent.task_id||payload.pipeline_operation_id!==parent.operation_id||
    payload.admission_digest!==compositionDigest(parent)||phase.proof.pipeline_operation_id!==parent.operation_id||
    phase.proof.task_id!==parent.task_id||phase.proof.request_digest!==parent.input_digest||
    phase.production.work.id!==parent.document.id||phase.production.work.revision!==event.document_revision||
    state.document.id!==parent.document.id||event.document_revision>state.document.revision||
    payload.expected_revision>state.revision||!/^[a-f0-9]{64}$/u.test(payload.position_digest))return false;
 const operation=state.operations.find(row=>row.id===parent.operation_id);
 if(!operation?.dispatched_at||operation.cancel_requested_at||event.timestamp<operation.dispatched_at)return false;
 const request=taskSessionCreationContinueRequestSchema.safeParse({schema_version:1,task_session_id:event.task_session_id,
  operation_id:payload.operation_id,expected_revision:payload.expected_revision,document_revision:event.document_revision});
 return request.success&&event.event_id===`control_${compositionDigest(request.data.operation_id)}`&&
   payload.request_digest===compositionDigest(request.data);
}
/** A failed application has no derived work; only the original deterministic rejection closes its intent. */
function closedFeedbackRejection(
 parent:CreationAdmissionV2,state:CreationStateV2,events:readonly CreationJournalEventV2[],
 request:CreationJournalEventV2,adoptedDecisionId:string|undefined,
):string[]|undefined {
 if(parent.source.kind!=="stage"||request.payload.type!=="phase.feedback.request")return;
 const source=parent.source;
 const requestPayload=request.payload,binding=requestPayload.binding,phase=state.production_phase;
 if(!phase||binding.model_digest!==source.model_digest)return;
 const originalDecision=events.find(event=>event.event_id===source.decision_event_id);
 if(originalDecision?.payload.type!=="model.decision")return;
 const originalDecisionPayload=originalDecision.payload;
 const originalRequest=events.find(event=>event.event_id===originalDecisionPayload.request_event_id);
 const knownWork=binding.work.revision===state.document.revision?compositionDigest(state.document)
  :binding.work.revision===phase.proof.prepared_document_revision?phase.proof.prepared_document_digest
  :phase.derivations?.find(row=>row.proof.to.revision===binding.work.revision)?.proof.to.digest;
 const intentDigest=compositionDigest(events.filter(event=>event.sequence<request.sequence&&
  (event.payload.type==="user.message"||event.payload.type==="control.notice"))
  .map(event=>({event_id:event.event_id,sequence:event.sequence,digest:compositionDigest(event)})));
 if(originalRequest?.payload.type!=="model.request"||binding.request_digest!==compositionDigest(originalRequest)||
    binding.resources_digest!==compositionDigest(requestPayload.applied_resources)||binding.intent_digest!==intentDigest||
    binding.work.id!==state.document.id||binding.work.digest!==knownWork)return;
 const decisions=events.filter(event=>event.payload.type==="phase.feedback.decision"&&event.payload.request_event_id===request.event_id);
 if(decisions.length!==1)return;
 const decision=decisions[0]!,decisionPayload=decision.payload;
 if(decisionPayload.type!=="phase.feedback.decision"||decisionPayload.decision.type==="reply"||
    decisionPayload.continuation_id!==source.continuation_id||
    adoptedDecisionId!==undefined&&adoptedDecisionId!==decision.event_id)return;
 const responses=events.filter(event=>event.payload.type==="phase.feedback.response"&&event.payload.request_event_id===request.event_id);
 if(responses.length!==1)return;
 const response=responses[0]!,responsePayload=response.payload;
 if(responsePayload.type!=="phase.feedback.response"||responsePayload.decision_event_id!==decision.event_id||
    responsePayload.continuation_id!==source.continuation_id||responsePayload.verified_previews.length)return;
 const applications=events.filter(event=>event.payload.type==="phase.feedback.application"&&event.payload.request_event_id===request.event_id);
 if(applications.length>1)return;
 const application=applications[0],applicationPayload=application?.payload;
 if(application&&(applicationPayload?.type!=="phase.feedback.application"||
    applicationPayload.decision_event_id!==decision.event_id||applicationPayload.continuation_id!==source.continuation_id))return;
 const operationId=applicationPayload?.type==="phase.feedback.application"?applicationPayload.operation_id:undefined;
 if(operationId&&(state.receipts.some(receipt=>receipt.operation_id===operationId)||
    phase.derivations?.some(row=>row.proof.operation_id===operationId)))return;
 const failures=events.filter(event=>event.payload.type===(application?"phase.feedback.observation":"phase.feedback.failure")&&
  "request_event_id" in event.payload&&event.payload.request_event_id===request.event_id);
 if(failures.length!==1)return;
 const failure=failures[0]!,failurePayload=failure.payload;
 if(!("message" in failurePayload)||!ProductionProjectionViolation.isReason(failurePayload.message))return;
 if(application){
  if(failurePayload.type!=="phase.feedback.observation"||failurePayload.status!=="failed"||
     failurePayload.operation_id!==operationId||failurePayload.receipt_revision!==undefined)return;
 }else if(failurePayload.type!=="phase.feedback.failure"||failurePayload.decision_event_id!==decision.event_id)return;
 const identity=compositionDigest([operationId??binding.operation_id,request.event_id,decision.event_id]).slice(0,40);
 if(failure.event_id!==`feedback_rejection_${application?"observation":"failure"}_${identity}`||
    response.event_id!==`feedback_rejection_response_${identity}`||
    failurePayload.continuation_id!==source.continuation_id||
    decision.sequence<=request.sequence||failure.sequence<=(application?.sequence??decision.sequence)||response.sequence<=failure.sequence||
    [decision,failure,response].some(event=>event.document_revision!==binding.work.revision||event.stage!==phase.review.stage))return;
 const interval=events.filter(event=>event.sequence>decision.sequence&&event.sequence<response.sequence);
 if(application){
  if(interval.some(event=>event.payload.type==="user.message"||event.payload.type==="control.notice"))return;
  return [];
 }
 const notices=interval.filter(event=>event.payload.type==="control.notice");
 if(notices.length>1||interval.some(event=>event.event_id!==failure.event_id&&event.payload.type!=="control.notice")||
    notices.some(event=>event.payload.type!=="control.notice"||
     event.payload.text!==`Creation capability unavailable: ${failurePayload.message}`||
     event.sequence>=failure.sequence||event.document_revision!==binding.work.revision||event.stage!==phase.review.stage))return;
 return notices.map(event=>event.event_id);
}
/** A retained feedback ID alone never waives a later user/control boundary. */
export function assertProductionPhaseIntent(parent:CreationAdmissionV2,state:CreationStateV2,events:readonly CreationJournalEventV2[],head:CreationJournalHeadV2|undefined):void{
 if(parent.source.kind!=="stage"){
  if((head?.revision??null)!==parent.intent_journal_revision){
   const boundary=parent.intent_journal_revision??0,remaining=events.filter(event=>event.sequence>=boundary),terminal=state.operations.some(operation=>operation.id===parent.operation_id&&operation.status==="succeeded");
   const approvalId=`approve_${compositionDigest(parent.operation_id)}`;
   const approval=parent.source.kind==="approved_plan"?state.receipts.find(receipt=>receipt.operation_id===approvalId&&receipt.document_revision===parent.document.revision&&
     receipt.command_identity===compositionDigest({kind:"set_policy",task_session_id:parent.task_session_id,operation_id:approvalId,
       execution_policy:{schema_version:1,mode:"plan_review",approved_plan_revision:parent.source.kind==="approved_plan"?parent.source.plan_revision:null}})):undefined;
   const recovered=approval?approvedContinueRecoveryPrefixLength(parent,remaining,approval.revision,approval.current_stage,compositionDigest):0;
   const diagnosticChat=(event:CreationJournalEventV2)=>parent.source.kind==="approved_plan"&&
     (event.payload.type==="recovery.chat.message"||event.payload.type==="recovery.chat.reply");
   const firstProduction=remaining.find(event=>!diagnosticChat(event));
   if(!head||head.revision!==head.event_count||remaining.length!==head.event_count-boundary||remaining.some((event,index)=>event.sequence!==boundary+index||event.task_session_id!==parent.task_session_id||
     !(diagnosticChat(event)||index<recovered||event===firstProduction&&isCreationApprovalHandoffEvent(parent,event,event.sequence)||approvedDramaCheckpointContinue(parent,state,event)||originalLocalDramaResume(parent,state,event)||terminal&&["user.production_assessment","user.series_assessment"].includes(event.payload.type))))throw Error("production_phase_unconsumed_intent");
  }
  return;
 }
 const source=parent.source,phase=state.production_phase,action=events.find(event=>event.event_id===source.action_event_id),decision=events.find(event=>event.event_id===source.decision_event_id);
 if(!phase||!action||!decision||compositionDigest(action)!==source.action_digest||compositionDigest(decision)!==source.decision_digest)throw Error("production_phase_original_action_changed");
 if(head?.continuation?.phase_feedback||head?.continuation?.conversation)throw Error("production_phase_unconsumed_intent");
 const closedRejectionNotices=new Set<string>();
 for(const event of events.filter(event=>event.sequence>action.sequence&&(event.payload.type==="user.message"||event.payload.type==="control.notice"))){
  if(event.payload.type!=="user.message"){if(closedRejectionNotices.has(event.event_id)||confirmedContinue(parent,state,event,events,head))continue;throw Error("production_phase_unconsumed_intent");}
  let adoptedFeedbackDecision:string|undefined;
  const conversation=events.find(value=>value.payload.type==="conversation.start"&&value.payload.binding.message_event_id===event.event_id);
  if(conversation?.payload.type==="conversation.start"){
   const p=conversation.payload,b=p.binding,outer=b.outer_action;
   const knownWork=conversation.document_revision===state.document.revision?compositionDigest(state.document):conversation.document_revision===phase.proof.prepared_document_revision?phase.proof.prepared_document_digest:phase.derivations?.find(row=>row.proof.to.revision===conversation.document_revision)?.proof.to.digest;
   if(!outer||outer.event_id!==action.event_id||outer.operation_id!==parent.operation_id||outer.digest!==compositionDigest(action)||b.model_digest!==source.model_digest||b.message_event_id!==event.event_id||b.message_sequence!==event.sequence||b.message_digest!==compositionDigest(event)||b.work_digest!==knownWork||b.phase!=="awaiting_review"||conversation.stage!==phase.review.stage||conversation.sequence<=event.sequence||p.continuation_id!==source.continuation_id)throw Error("production_phase_unconsumed_intent");
   const adoptedRequests=events.filter(value=>value.payload.type==="phase.feedback.request"&&value.payload.binding.feedback.event_id===event.event_id&&value.payload.adopted_conversation_id===p.conversation_id);
   if(adoptedRequests.length){
    const adoptedRequest=adoptedRequests[0]!,q=adoptedRequest.payload;
    if(adoptedRequests.length!==1||q.type!=="phase.feedback.request")throw Error("production_phase_unconsumed_intent");
    const adopted=events.find(value=>value.event_id===q.adopted_decision_event_id),model=adopted?.payload.type==="model.decision"?events.find(value=>value.event_id===(adopted.payload.type==="model.decision"?adopted.payload.request_event_id:undefined)):undefined;
    const restricted=events.find(value=>value.payload.type==="phase.feedback.decision"&&value.payload.request_event_id===adoptedRequest.event_id);
    if(adopted?.payload.type!=="model.decision"||adopted.payload.continuation_id!==source.continuation_id||adopted.payload.conversation_id!==p.conversation_id||adopted.document_revision!==conversation.document_revision||adopted.sequence>=adoptedRequest.sequence||model?.payload.type!=="model.request"||model.payload.continuation_id!==source.continuation_id||model.payload.conversation_id!==p.conversation_id||model.sequence<=conversation.sequence||model.sequence>=adopted.sequence||canonicalCreationValue(model.payload.applied_resources)!==canonicalCreationValue(q.applied_resources)||restricted?.payload.type!=="phase.feedback.decision"||canonicalCreationValue(adopted.payload.decision)!==canonicalCreationValue(restricted.payload.decision))throw Error("production_phase_unconsumed_intent");
    adoptedFeedbackDecision=restricted.event_id;
   }else{
    const finish=events.find(value=>value.payload.type==="conversation.finish"&&value.payload.conversation_id===p.conversation_id&&value.payload.continuation_id===source.continuation_id&&value.sequence>conversation.sequence);
    const response=finish&&events.findLast(value=>value.payload.type==="assistant.response"&&value.payload.conversation_id===p.conversation_id&&value.sequence<finish.sequence);
    const responsePayload=response?.payload,reply=responsePayload?.type==="assistant.response"&&events.find(value=>value.event_id===responsePayload.decision_event_id),replyPayload=reply&&reply.payload;
    const modelRequest=replyPayload&&replyPayload.type==="model.decision"&&events.find(value=>value.event_id===replyPayload.request_event_id);
    if(!finish||finish.payload.type!=="conversation.finish"||finish.payload.resume_work||finish.document_revision!==conversation.document_revision||!response||response.document_revision!==conversation.document_revision||!reply||reply.payload.type!=="model.decision"||reply.payload.decision.type!=="reply"||reply.payload.conversation_id!==p.conversation_id||reply.payload.continuation_id!==source.continuation_id||!modelRequest||modelRequest.payload.type!=="model.request"||modelRequest.payload.conversation_id!==p.conversation_id||modelRequest.payload.continuation_id!==source.continuation_id||modelRequest.sequence<=conversation.sequence||reply.sequence<=modelRequest.sequence||response.sequence<=reply.sequence)throw Error("production_phase_unconsumed_intent");
    for(const nested of events.filter(value=>value.sequence>conversation.sequence&&value.sequence<finish.sequence&&value.payload.type==="action.intent"&&value.payload.conversation_id===p.conversation_id)){
     if(nested.payload.type!=="action.intent")continue;const operation=nested.payload.operation_id;
     const observed=events.findLast(value=>value.payload.type==="action.observation"&&value.payload.conversation_id===p.conversation_id&&value.payload.action_event_id===nested.event_id&&value.payload.operation_id===operation&&value.sequence<finish.sequence);
     if(!observed||observed.payload.type!=="action.observation"||!["succeeded","failed"].includes(observed.payload.status))throw Error("production_phase_unconsumed_intent");
    }
    continue;
   }
  }
  const requests=events.filter(request=>request.payload.type==="phase.feedback.request"&&request.payload.binding.feedback.event_id===event.event_id);
  if(requests.length!==1)throw Error("production_phase_unconsumed_intent");
  const request=requests[0]!;if(request.payload.type!=="phase.feedback.request")throw Error("production_phase_unconsumed_intent");
  const binding=request.payload.binding;
  if(binding.feedback.sequence!==event.sequence||binding.feedback.digest!==compositionDigest(event)||binding.operation_id!==parent.operation_id||binding.action_event_id!==action.event_id||binding.phase_id!==phase.proof.phase_id||binding.phase_proof_digest!==compositionDigest(phase.proof)||request.sequence<=event.sequence||request.payload.continuation_id!==source.continuation_id)throw Error("production_phase_unconsumed_intent");
  const rejectedNotices=closedFeedbackRejection(parent,state,events,request,adoptedFeedbackDecision);
  if(rejectedNotices!==undefined){for(const id of rejectedNotices)closedRejectionNotices.add(id);continue;}
  const response=events.find(value=>value.sequence>request.sequence&&(value.payload.type==="phase.feedback.response"||value.payload.type==="phase.feedback.failure")&&value.payload.request_event_id===request.event_id&&value.payload.continuation_id===source.continuation_id);
  if(!response)throw Error("production_phase_unconsumed_intent");
  if(response.payload.type==="phase.feedback.failure"){
   if(response.payload.decision_event_id!==undefined)throw Error("production_phase_unconsumed_intent");
   continue;
  }
  if(response.payload.type!=="phase.feedback.response")throw Error("production_phase_unconsumed_intent");
  const decisionId=response.payload.decision_event_id;
  const reply=events.find(value=>value.event_id===decisionId);
  if(!reply||adoptedFeedbackDecision&&reply.event_id!==adoptedFeedbackDecision||reply.payload.type!=="phase.feedback.decision"||reply.payload.request_event_id!==request.event_id||reply.sequence<=request.sequence||reply.sequence>=response.sequence)throw Error("production_phase_unconsumed_intent");
  if(reply.payload.decision.type==="reply")continue;
  const application=events.find(value=>value.payload.type==="phase.feedback.application"&&value.payload.request_event_id===request.event_id&&value.payload.decision_event_id===reply.event_id);
  if(!application||application.payload.type!=="phase.feedback.application")throw Error("production_phase_unconsumed_intent");
  const operationId=application.payload.operation_id,derived=phase.derivations?.find(value=>value.proof.operation_id===operationId&&value.proof.feedback_event_id===event.event_id),receipt=state.receipts.find(value=>value.operation_id===operationId);
  const observed=events.find(value=>value.payload.type==="phase.feedback.observation"&&value.payload.request_event_id===request.event_id&&value.payload.operation_id===operationId&&value.payload.status==="succeeded"&&value.payload.receipt_revision===receipt?.revision&&value.sequence<response.sequence);
  if(!derived||!receipt||!observed||derived.receipt_revision!==receipt.revision||receipt.document_revision!==response.document_revision)throw Error("production_phase_unconsumed_intent");
  if(adoptedFeedbackDecision&&(derived.proof.from.revision!==conversation!.document_revision||derived.proof.to.revision!==response.document_revision||derived.review.document_revision!==response.document_revision||derived.proof.to.digest!==(response.document_revision===state.document.revision?compositionDigest(state.document):phase.derivations?.find(row=>row.proof.to.revision===response.document_revision)?.proof.to.digest)))throw Error("production_phase_unconsumed_intent");
 }
}

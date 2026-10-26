import {CreationPhaseFeedbackRejection,recordPhaseFeedbackRejection} from "./phase-feedback-rejection.js";
export {CreationPhaseFeedbackRejection} from "./phase-feedback-rejection.js";
import {creationAppliedResourceProof,creationJournalEventSchema,phaseFeedbackBindingSchema,phaseFeedbackDecisionSchema,parseCreationAppliedResources,parseCreationTurn,type CreationJournalEventV2,type CreationJournalStore,type CreationDecisionPort,type CreationTurnV2,type CreationAppliedResourceV1,type PhaseFeedbackBinding,type PhaseFeedbackDecision} from "@onepix/agent-contracts";
import {CreationSessionError,canonicalCreationValue,type CreationSessionService,type CreationStateV2} from "@onepix/application";
import {artifactRefSchema,type ArtifactRef,type TaskSessionId} from "@onepix/domain";
import type {CreationRunResult} from "./creation-runner.js";
type Event=CreationJournalEventV2;
export interface CreationPhaseFeedbackReceipt {receipt_revision:number;document_revision:number;previews:ArtifactRef[];}
export interface CreationPhaseFeedbackPort {
 /** Authenticate original owner, retained model/resources, exact current review and actual user event. */
 prepare(input:{state:CreationStateV2;action:Event;decision:Event;feedback:Event;signal:AbortSignal}):Promise<{binding:PhaseFeedbackBinding;turn:CreationTurnV2;applied_resources:readonly CreationAppliedResourceV1[]}|undefined>;
 verify(binding:PhaseFeedbackBinding,signal:AbortSignal):Promise<void>;
 /** Pure candidate check before reserving any application or effects. */
 validateCandidate?(input:{binding:PhaseFeedbackBinding;decision:PhaseFeedbackDecision;signal:AbortSignal}):Promise<void>;
 apply(input:{task_session_id:TaskSessionId;binding:PhaseFeedbackBinding;decision:PhaseFeedbackDecision;operation_id:string;signal:AbortSignal}):Promise<CreationPhaseFeedbackReceipt>;
 /** Read only exact committed receipt. Missing or unknown never authorizes resubmission. */
 lookup(input:{task_session_id:TaskSessionId;binding:PhaseFeedbackBinding;decision:PhaseFeedbackDecision;operation_id:string;signal:AbortSignal}):Promise<CreationPhaseFeedbackReceipt|undefined>;
}
async function digest(value:unknown){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalCreationValue(value))))).map(b=>b.toString(16).padStart(2,"0")).join("");}
/** One restricted feedback turn inside the original continuation's pending pipeline action. */
export class CreationPhaseFeedbackRunner {
 constructor(readonly options:{activeTimeClock?:{now():number};journal:CreationJournalStore;sessions:CreationSessionService;port:CreationPhaseFeedbackPort;decisions:CreationDecisionPort;clock:{now():Date};context:{fits(turn:CreationTurnV2,resources:readonly CreationAppliedResourceV1[]):boolean};artifacts:{verify(id:TaskSessionId,ref:ArtifactRef):Promise<unknown>}}){}
 async run(input:{task_session_id:TaskSessionId;continuation_id:string;signal:AbortSignal;adopt?:{decision:Event;request:Event;feedback:Event}}):Promise<CreationRunResult|undefined>{
  const d=this.options,id=input.task_session_id,events:Event[]=[];
  const originalHead=await d.journal.readHead(id),c=originalHead?.continuation,state=await d.sessions.get(id);
  if(!state||!c||c.status!=="active"||c.continuation_id!==input.continuation_id||!c.active_action||!c.active_decision)return undefined;
  const required=new Set([c.active_action.event_id,c.active_decision.event_id,c.phase_feedback?.decision?.event_id,c.phase_feedback?.request_event_id]);
  let actionSequence=Infinity,selectedFeedback=false;
  const visit=(event:Event)=>{
   if(event.event_id===c.active_action!.event_id)actionSequence=event.sequence;
   if(required.has(event.event_id))events.push(event);
   else if(!selectedFeedback&&event.payload.type==="user.message"&&event.sequence>actionSequence&&!c.consumed_phase_feedback?.includes(event.event_id)){events.push(event);selectedFeedback=true;}
  };
  if(d.journal.visit)await d.journal.visit(id,visit);else{let cursor:number|undefined;do{const page=await d.journal.page(id,{...(cursor===undefined?{}:{after_sequence:cursor}),limit:100});page.items.forEach(visit);cursor=page.next_cursor;}while(cursor!==undefined);}
  const append=async(payload:Event["payload"],document_revision:number,expected?:number)=>{
   const head=await d.journal.readHead(id);input.signal.throwIfAborted();
   if(expected!==undefined&&head?.revision!==expected)throw Error("phase_feedback_reservation_conflict");
   return d.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:crypto.randomUUID(),sequence:head!.event_count,timestamp:d.clock.now().toISOString(),document_revision,stage:"rough_cut",payload}),head!.revision);
  };
  const run={continuation_id:c.continuation_id};let slot=c.phase_feedback;
  const exhausted=async()=>{const time=(await d.journal.readHead(id))?.continuation?.execution_time;return !!time&&time.policy.max_active_ms!==null&&time.charged_ms>=time.policy.max_active_ms;};
  const reserve=async(call_event_id:string,kind:"model"|"tool",revision:number)=>{
   const time=(await d.journal.readHead(id))!.continuation!.execution_time;
   if(!time)return {signal:input.signal,settle:async()=>{}};
   const reserved_ms=time.policy.max_active_ms===null?time.policy.max_dispatch_ms:Math.min(time.policy.max_dispatch_ms,time.policy.max_active_ms-time.charged_ms);
   if(reserved_ms<=0)throw Error("active_time_budget_exhausted");
   await append({type:"execution.time.reserve",...run,call_event_id,kind,reserved_ms},revision);
   const now=()=>d.activeTimeClock?.now()??performance.now(),started=now();
   return {signal:AbortSignal.any([input.signal,AbortSignal.timeout(reserved_ms)]),settle:()=>append({type:"execution.time.settle",...run,call_event_id,elapsed_ms:Math.min(reserved_ms,Math.max(0,Math.ceil(now()-started)))},revision)};
  };
  if(!slot){
   const action=events.find(e=>e.event_id===c.active_action!.event_id),decision=events.find(e=>e.event_id===c.active_decision!.event_id);
   const feedback=input.adopt?.feedback??events.find(e=>e.payload.type==="user.message"&&e.sequence>(action?.sequence??Infinity)&&!c.consumed_phase_feedback?.includes(e.event_id));
   if(!action||!decision||!feedback)return undefined;
   if(!input.adopt&&await exhausted())return {status:"blocked",reason:"active_time_budget_exhausted"};
   if(!input.adopt&&c.model_call_limit!==null&&c.model_calls>=c.model_call_limit)return {status:"blocked",reason:"phase_feedback_model_budget"};
   const prepared=await d.port.prepare({state,action,decision,feedback,signal:input.signal});if(!prepared)return undefined;
   const binding=phaseFeedbackBindingSchema.parse(prepared.binding),turn=parseCreationTurn(prepared.turn),applied=parseCreationAppliedResources(prepared.applied_resources);
   if(binding.action_event_id!==action.event_id||action.payload.type!=="action.intent"||binding.operation_id!==action.payload.operation_id||binding.feedback.event_id!==feedback.event_id||binding.feedback.sequence!==feedback.sequence||binding.feedback.digest!==await digest(feedback)||binding.work.revision!==state.document.revision||binding.work.digest!==await digest(state.document)||binding.resources_digest!==await digest(applied.map(creationAppliedResourceProof))||turn.tools.length||turn.document.revision!==binding.work.revision||canonicalCreationValue(turn.document)!==canonicalCreationValue(state.document)||turn.task_session_id!==id||turn.current_stage!=="rough_cut")throw Error("phase_feedback_context_mismatch");
   if(!d.context.fits(turn,applied))return {status:"blocked",reason:"context_limit"};
   if(input.adopt){
     const {decision:adopted,request:original}=input.adopt,slot=c.conversation;
     if(!slot||slot.active_decision?.event_id!==adopted.event_id||adopted.payload.type!=="model.decision"||original.payload.type!=="model.request"||adopted.payload.conversation_id!==slot.conversation_id||original.payload.conversation_id!==slot.conversation_id||adopted.payload.request_event_id!==original.event_id||canonicalCreationValue(original.payload.applied_resources)!==canonicalCreationValue(applied.map(creationAppliedResourceProof)))throw Error("phase_feedback_adopted_decision_mismatch");
     phaseFeedbackDecisionSchema.parse(adopted.payload.decision);
   }
   await d.port.verify(binding,input.signal);
   const request=await append({type:"phase.feedback.request",...run,...(input.adopt?{adopted_conversation_id:c.conversation!.conversation_id,adopted_decision_event_id:input.adopt.decision.event_id}:{}),binding,applied_resources:applied.map(creationAppliedResourceProof)},binding.work.revision,originalHead!.revision);
   if(!request.appended)return {status:"unknown",reason:"phase_feedback_model_unknown"};
   try{await d.port.verify(binding,input.signal);}catch(error){await append({type:"phase.feedback.failure",...run,request_event_id:request.event.event_id,message:error instanceof Error?error.message:"phase_feedback_stale"},binding.work.revision);return {status:"blocked",reason:"phase_feedback_stale"};}
   const timing=input.adopt?undefined:await reserve(request.event.event_id,"model",binding.work.revision);
   let response:unknown;
   try{response=input.adopt&&input.adopt.decision.payload.type==="model.decision"?input.adopt.decision.payload.decision:await d.decisions.decide({...turn,...(c.execution_time&&c.execution_time.policy.max_active_ms!==null?{remaining_active_ms:c.execution_time.policy.max_active_ms-c.execution_time.charged_ms}:{})},{signal:timing!.signal,applied_resources:applied});await timing?.settle();}
   catch(error){if(error instanceof CreationSessionError&&error.code==="BUDGET_EXCEEDED"){await timing?.settle();await append({type:"phase.feedback.failure",...run,request_event_id:request.event.event_id,message:"Task service call budget exhausted"},binding.work.revision);return {status:"blocked",reason:"model_budget"};}await append({type:"phase.feedback.unknown",...run,request_event_id:request.event.event_id,message:"Original restricted model reply unavailable"},binding.work.revision);return {status:"unknown",reason:"phase_feedback_model_unknown"};}
   const parsedResponse=phaseFeedbackDecisionSchema.safeParse(response);
   if(!parsedResponse.success){await append({type:"phase.feedback.failure",...run,request_event_id:request.event.event_id,message:"Returned model decision is outside the restricted phase feedback contract"},binding.work.revision);return {status:"blocked",reason:"phase_feedback_decision_rejected"};}
   const parsed=parsedResponse.data;
   const decisionResult=await append({type:"phase.feedback.decision",...run,request_event_id:request.event.event_id,decision:parsed},binding.work.revision);events.push(decisionResult.event);slot=decisionResult.head.continuation!.phase_feedback!;
  }
  if(!slot.decision){
   const savedRequest=events.find(event=>event.event_id===slot!.request_event_id);
   if(savedRequest?.payload.type==="phase.feedback.request"&&savedRequest.payload.adopted_decision_event_id){
    const requestPayload=savedRequest.payload;let adopted:Event|undefined;
    const find=(event:Event)=>{if(event.event_id===requestPayload.adopted_decision_event_id)adopted=event;};
    if(d.journal.visit)await d.journal.visit(id,find);else{let cursor:number|undefined;do{const page=await d.journal.page(id,{...(cursor===undefined?{}:{after_sequence:cursor}),limit:100});page.items.forEach(find);cursor=page.next_cursor;}while(cursor!==undefined);}
    if(!adopted||adopted.payload.type!=="model.decision"||adopted.payload.conversation_id!==requestPayload.adopted_conversation_id||adopted.sequence>=savedRequest.sequence)throw Error("phase_feedback_adopted_decision_missing");
    const decision=phaseFeedbackDecisionSchema.parse(adopted.payload.decision);
    const result=await append({type:"phase.feedback.decision",...run,request_event_id:slot.request_event_id,decision},slot.binding.work.revision);
    events.push(result.event);slot=result.head.continuation!.phase_feedback!;
   }
  }
  if(!slot.decision)return {status:"unknown",reason:"phase_feedback_model_unknown"};
  const event=events.find(e=>e.event_id===slot!.decision!.event_id);if(event?.payload.type!=="phase.feedback.decision")throw Error("phase_feedback_decision_missing");
  const decision=event.payload.decision,binding=slot.binding,request={...run,request_event_id:slot.request_event_id};let receipt:CreationPhaseFeedbackReceipt|undefined;
  if(decision.type==="reply")await d.port.verify(binding,input.signal);
  else{
   let application=slot.application,fresh=false;
   if(!application){
    if(await exhausted())return {status:"blocked",reason:"active_time_budget_exhausted"};
    const head=await d.journal.readHead(id);if(head!.continuation!.tool_call_limit!==null&&head!.continuation!.tool_calls>=head!.continuation!.tool_call_limit)return {status:"blocked",reason:"phase_feedback_tool_budget"};
    await d.port.verify(binding,input.signal);
    try {await d.port.validateCandidate?.({binding,decision,signal:input.signal});}
    catch(error) {
      if(!(error instanceof CreationPhaseFeedbackRejection))throw error;
      await d.port.verify(binding,input.signal);
      await recordPhaseFeedbackRejection({journal:d.journal,sessions:d.sessions,clock:d.clock,task_session_id:id,continuation_id:c.continuation_id,request_event_id:slot.request_event_id,decision_event_id:event.event_id,expected_head_revision:head!.revision,binding,rejection:error,signal:input.signal});
      return {status:"awaiting_review",reason:"phase_feedback_candidate_rejected"};
    }
    const saved=await append({type:"phase.feedback.application",...request,decision_event_id:event.event_id,operation_id:crypto.randomUUID()},binding.work.revision,head!.revision);application=saved.head.continuation!.phase_feedback!.application!;fresh=true;
   }
   const timing=fresh?await reserve(application.event_id,"tool",binding.work.revision):undefined;
   const applicationInput={task_session_id:id,binding,decision,operation_id:application.operation_id,signal:timing?.signal??input.signal};
   try{receipt=fresh?await d.port.apply(applicationInput):await d.port.lookup(applicationInput);if(receipt)await timing?.settle();}
   catch(error){
    if(error instanceof CreationPhaseFeedbackRejection){
      await timing?.settle();
      await recordPhaseFeedbackRejection({journal:d.journal,sessions:d.sessions,clock:d.clock,task_session_id:id,continuation_id:c.continuation_id,request_event_id:slot.request_event_id,decision_event_id:event.event_id,operation_id:application.operation_id,binding,rejection:error,signal:input.signal});
      return {status:"awaiting_review",reason:"phase_feedback_candidate_rejected"};
    }
    if(slot.status!=="applied"&&slot.status!=="failed")await append({type:"phase.feedback.unknown",...request,message:"Original local application outcome requires exact receipt reconciliation"},binding.work.revision);return {status:"unknown",reason:"phase_feedback_application_unknown"};}
   if(!receipt)return {status:"unknown",reason:"phase_feedback_application_unknown"};
   if(slot.status!=="applied")await append({type:"phase.feedback.observation",...request,operation_id:application.operation_id,status:"succeeded",receipt_revision:receipt.receipt_revision},receipt.document_revision);
   else if(receipt.receipt_revision!==application.receipt_revision||receipt.document_revision!==slot.result_document_revision)throw Error("phase_feedback_receipt_mismatch");
  }
  const verified_previews:ArtifactRef[]=[];
  for(const raw of receipt?.previews??[]){const ref=artifactRefSchema.parse(raw),verified=artifactRefSchema.parse(await d.artifacts.verify(id,ref));if(canonicalCreationValue(ref)!==canonicalCreationValue(verified))throw Error("phase_feedback_preview_mismatch");verified_previews.push(verified);}
  const latest=await d.sessions.get(id);if(latest?.document.revision!==(receipt?.document_revision??binding.work.revision))throw Error("phase_feedback_response_stale");
  await append({type:"phase.feedback.response",...request,decision_event_id:event.event_id,text:decision.assistant_message,verified_previews},latest.document.revision);
  return {status:"awaiting_review",reason:"phase_feedback_review"};
 }
}

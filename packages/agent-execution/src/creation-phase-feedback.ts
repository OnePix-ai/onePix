import {creationAppliedResourceProof,creationJournalEventSchema,phaseFeedbackBindingSchema,phaseFeedbackDecisionSchema,parseCreationAppliedResources,parseCreationTurn,type CreationJournalEventV1,type CreationJournalStore,type CreationDecisionPort,type CreationTurnV1,type CreationAppliedResourceV1,type PhaseFeedbackBinding,type PhaseFeedbackDecision} from "@onepix/agent-contracts";
import {canonicalCreationValue,type CreationSessionService,type CreationStateV1} from "@onepix/application";
import {artifactRefSchema,type ArtifactRef,type TaskSessionId} from "@onepix/domain";
import type {CreationRunResult} from "./creation-runner.js";
type Event=CreationJournalEventV1;
export interface CreationPhaseFeedbackReceipt {receipt_revision:number;document_revision:number;previews:ArtifactRef[];}
export interface CreationPhaseFeedbackPort {
 /** Authenticate original owner, retained model/resources, exact current review and actual user event. */
 prepare(input:{state:CreationStateV1;action:Event;decision:Event;feedback:Event;signal:AbortSignal}):Promise<{binding:PhaseFeedbackBinding;turn:CreationTurnV1;applied_resources:readonly CreationAppliedResourceV1[]}|undefined>;
 verify(binding:PhaseFeedbackBinding,signal:AbortSignal):Promise<void>;
 apply(input:{task_session_id:TaskSessionId;binding:PhaseFeedbackBinding;decision:PhaseFeedbackDecision;operation_id:string;signal:AbortSignal}):Promise<CreationPhaseFeedbackReceipt>;
 /** Read only exact committed receipt. Missing or unknown never authorizes resubmission. */
 lookup(input:{task_session_id:TaskSessionId;binding:PhaseFeedbackBinding;decision:PhaseFeedbackDecision;operation_id:string;signal:AbortSignal}):Promise<CreationPhaseFeedbackReceipt|undefined>;
}
async function digest(value:unknown){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalCreationValue(value))))).map(b=>b.toString(16).padStart(2,"0")).join("");}
/** One restricted feedback turn inside the original continuation's pending pipeline action. */
export class CreationPhaseFeedbackRunner {
 constructor(readonly options:{journal:CreationJournalStore;sessions:CreationSessionService;port:CreationPhaseFeedbackPort;decisions:CreationDecisionPort;clock:{now():Date};context:{fits(turn:CreationTurnV1,resources:readonly CreationAppliedResourceV1[]):boolean};artifacts:{verify(id:TaskSessionId,ref:ArtifactRef):Promise<unknown>}}){}
 async run(input:{task_session_id:TaskSessionId;continuation_id:string;signal:AbortSignal}):Promise<CreationRunResult|undefined>{
  const d=this.options,id=input.task_session_id,events:Event[]=[];
  const originalHead=await d.journal.readHead(id),c=originalHead?.continuation,state=await d.sessions.get(id);
  if(!state||!c||c.status!=="active"||c.continuation_id!==input.continuation_id||!c.active_action||!c.active_decision)return undefined;
  const required=new Set([c.active_action.event_id,c.active_decision.event_id,c.phase_feedback?.decision?.event_id]);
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
   return d.journal.append(creationJournalEventSchema.parse({schema_version:1,task_session_id:id,event_id:crypto.randomUUID(),sequence:head!.event_count,timestamp:d.clock.now().toISOString(),document_revision,stage:"rough_cut",payload}),head!.revision);
  };
  const run={continuation_id:c.continuation_id};let slot=c.phase_feedback;
  if(!slot){
   const action=events.find(e=>e.event_id===c.active_action!.event_id),decision=events.find(e=>e.event_id===c.active_decision!.event_id);
   const feedback=events.find(e=>e.payload.type==="user.message"&&e.sequence>(action?.sequence??Infinity)&&!c.consumed_phase_feedback?.includes(e.event_id));
   if(!action||!decision||!feedback)return undefined;
   if(c.model_calls>=c.model_call_limit)return {status:"blocked",reason:"phase_feedback_model_budget"};
   const prepared=await d.port.prepare({state,action,decision,feedback,signal:input.signal});if(!prepared)return undefined;
   const binding=phaseFeedbackBindingSchema.parse(prepared.binding),turn=parseCreationTurn(prepared.turn),applied=parseCreationAppliedResources(prepared.applied_resources);
   if(binding.action_event_id!==action.event_id||action.payload.type!=="action.intent"||binding.operation_id!==action.payload.operation_id||binding.feedback.event_id!==feedback.event_id||binding.feedback.sequence!==feedback.sequence||binding.feedback.digest!==await digest(feedback)||binding.work.revision!==state.document.revision||binding.work.digest!==await digest(state.document)||binding.resources_digest!==await digest(applied.map(creationAppliedResourceProof))||turn.tools.length||turn.document.revision!==binding.work.revision||canonicalCreationValue(turn.document)!==canonicalCreationValue(state.document)||turn.task_session_id!==id||turn.current_stage!=="rough_cut")throw Error("phase_feedback_context_mismatch");
   if(!d.context.fits(turn,applied))return {status:"blocked",reason:"context_limit"};
   await d.port.verify(binding,input.signal);
   const request=await append({type:"phase.feedback.request",...run,binding,applied_resources:applied.map(creationAppliedResourceProof)},binding.work.revision,originalHead!.revision);
   if(!request.appended)return {status:"unknown",reason:"phase_feedback_model_unknown"};
   try{await d.port.verify(binding,input.signal);}catch(error){await append({type:"phase.feedback.failure",...run,request_event_id:request.event.event_id,message:error instanceof Error?error.message:"phase_feedback_stale"},binding.work.revision);return {status:"blocked",reason:"phase_feedback_stale"};}
   let response:unknown;
   try{response=await d.decisions.decide(turn,{signal:input.signal,applied_resources:applied});}
   catch{await append({type:"phase.feedback.unknown",...run,request_event_id:request.event.event_id,message:"Original restricted model reply unavailable"},binding.work.revision);return {status:"unknown",reason:"phase_feedback_model_unknown"};}
   const parsedResponse=phaseFeedbackDecisionSchema.safeParse(response);
   if(!parsedResponse.success){await append({type:"phase.feedback.failure",...run,request_event_id:request.event.event_id,message:"Returned model decision is outside the restricted phase feedback contract"},binding.work.revision);return {status:"blocked",reason:"phase_feedback_decision_rejected"};}
   const parsed=parsedResponse.data;
   const decisionResult=await append({type:"phase.feedback.decision",...run,request_event_id:request.event.event_id,decision:parsed},binding.work.revision);events.push(decisionResult.event);slot=decisionResult.head.continuation!.phase_feedback!;
  }
  if(!slot.decision)return {status:"unknown",reason:"phase_feedback_model_unknown"};
  const event=events.find(e=>e.event_id===slot!.decision!.event_id);if(event?.payload.type!=="phase.feedback.decision")throw Error("phase_feedback_decision_missing");
  const decision=event.payload.decision,binding=slot.binding,request={...run,request_event_id:slot.request_event_id};let receipt:CreationPhaseFeedbackReceipt|undefined;
  if(decision.type==="reply")await d.port.verify(binding,input.signal);
  else{
   let application=slot.application,fresh=false;
   if(!application){
    const head=await d.journal.readHead(id);if(head!.continuation!.tool_calls>=head!.continuation!.tool_call_limit)return {status:"blocked",reason:"phase_feedback_tool_budget"};
    await d.port.verify(binding,input.signal);
    const saved=await append({type:"phase.feedback.application",...request,decision_event_id:event.event_id,operation_id:crypto.randomUUID()},binding.work.revision,head!.revision);application=saved.head.continuation!.phase_feedback!.application!;fresh=true;
   }
   const applicationInput={task_session_id:id,binding,decision,operation_id:application.operation_id,signal:input.signal};
   try{receipt=fresh?await d.port.apply(applicationInput):await d.port.lookup(applicationInput);}
   catch{if(slot.status!=="applied"&&slot.status!=="failed")await append({type:"phase.feedback.unknown",...request,message:"Original local application outcome requires exact receipt reconciliation"},binding.work.revision);return {status:"unknown",reason:"phase_feedback_application_unknown"};}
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

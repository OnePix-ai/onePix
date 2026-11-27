import {creationOperationOutcomeSchema} from "@onepix/application";
import { creationJournalEventSchema, preflightSafeJsonValue, type CreationJournalEventV2 } from "@onepix/agent-contracts";
import type { DesktopCreationEntry } from "./creation-entry.js";
import { intentDigest } from "./creation-intent.js";

type CompletionOwner = Pick<DesktopCreationEntry,"journal"|"sessions"|"admissions"|"originalAdmission"|"lookup"|"verifyOriginalFinalArtifact">;
type AbandonedAnalysis = { operationId: string; verify: () => Promise<void> };
/** Native notifications and explicit commands may close a verified original.
 * A read may close an abandoned analysis under its newly acquired lease. */
export async function finishNativeCreationCompletion(entry:CompletionOwner,id:string,now:()=>string,signal?:AbortSignal,abandonedAnalysis?:AbandonedAnalysis):Promise<boolean> {
 signal?.throwIfAborted();
 const state=await entry.sessions.get(id),head=await entry.journal.readHead(id),cursor=head?.continuation;
 if(!state||(!["completed","failed","working"].includes(state.session.phase)&&!(abandonedAnalysis&&state.session.phase==="awaiting_review"))||
     (state.session.pending_review&&!abandonedAnalysis)||!head||cursor?.status!=="active"||
     cursor.active_request||cursor.active_compaction||cursor.unknown_compaction||cursor.conversation||cursor.phase_feedback)return false;
 const events:CreationJournalEventV2[]=[];
 await entry.journal.visit(id,event=>events.push(event));
 let decisionId=cursor.active_decision?.event_id;
 // Resume only this owner's deterministic acknowledgement if a crash happened
 // after it cleared active_decision but before continuation.finish was saved.
 if(!decisionId){
  const response=events.at(-1);
  if(response?.payload.type!=="assistant.response"||response.payload.continuation_id!==cursor.continuation_id)return false;
  decisionId=response.payload.decision_event_id;
 }
 const action=events.findLast(event=>event.payload.type==="action.intent"&&event.payload.continuation_id===cursor.continuation_id&&event.payload.decision_event_id===decisionId);
 const decision=events.find(event=>event.event_id===decisionId);
 if(action?.payload.type!=="action.intent"||action.payload.conversation_id!==undefined||decision?.payload.type!=="model.decision"||
     decision.payload.conversation_id!==undefined||decision.payload.continuation_id!==cursor.continuation_id||decision.payload.decision.type!=="command"||
     decision.sequence>=action.sequence||decision.stage!==action.stage||decision.document_revision!==action.document_revision)return false;
 const eventId=(kind:string)=>`native_completion_${intentDigest([action.event_id,kind]).slice(0,40)}`;
 if(!cursor.active_decision&&events.at(-1)?.event_id!==eventId("response"))return false;
 if(cursor.active_decision&&(cursor.active_decision.type!=="command"||cursor.active_decision.document_revision!==decision.document_revision||cursor.active_decision.stage!==decision.stage))return false;
 if(cursor.active_action&&(cursor.active_action.event_id!==action.event_id||cursor.active_action.operation_id!==action.payload.operation_id||cursor.active_action.decision_event_id!==decision.event_id))return false;
 if(events.some(event=>event.sequence>action.sequence&&(event.payload.type==="control.notice"&&
     (abandonedAnalysis||event.payload.text==="The user cancelled future progression.")||abandonedAnalysis&&event.payload.type==="user.message")))return false;
 const operationId=action.payload.operation_id;
 const admission=await entry.admissions.get(operationId),operation=state.operations.find(value=>value.id===operationId);
 if(!admission||admission.task_session_id!==id||admission.source.kind!=="stage"||!operation||operation.cancel_requested_at||
     !["succeeded","failed"].includes(operation.status)||operation.outcome?.status!==operation.status||
     operation.provider_calls?.some(call=>call.status==="unknown"||call.status==="dispatched"))return false;
 if(abandonedAnalysis&&(abandonedAnalysis.operationId!==operationId||operation.capability!=="asset.analysis"||
     "kind" in admission.request||admission.request.pipeline_id!=="asset.analysis"||
     operation.provider_id!=="desktop_pipeline"||operation.provider_receipt!==admission.task_id||
     operation.document_revision!==admission.document.revision||action.document_revision!==admission.document.revision||
     intentDigest(state.document)!==intentDigest(admission.document)||
     decision.payload.decision.tool.id!=="creation.asset.analyze"||decision.payload.decision.tool.version!=="1.0.0"||
     operation.outcome.status==="failed"&&operation.outcome.error?.retryable!==false))return false;
 // Interactive confirmation advances the session to working before the
 // original kernel finishes. A definite failure leaves that work intact.
 // Only its exact sealed production owner may close this still-working tail.
 if(state.session.phase==="working"&&!abandonedAnalysis){
  const phase=state.production_phase,proof=phase?.proof,plan=phase?.production;
  const pipeline=!("kind"in admission.request)&&["standard","asset-based","short-drama"].includes(admission.request.pipeline_id)&&operation.capability===admission.request.pipeline_id&&decision.payload.decision.tool.id==="pipeline.execute"&&decision.payload.decision.tool.version==="1.0.0";
  const sealed=proof&&plan&&proof.pipeline_operation_id===operationId&&proof.task_id===admission.task_id&&proof.original_document_revision===admission.document.revision&&proof.request_digest===admission.input_digest&&plan.phase_id===proof.phase_id&&plan.request_digest===proof.request_digest&&plan.checkpoint_digest===proof.checkpoint_digest&&plan.work.id===state.document.id&&plan.work.revision===state.document.revision&&plan.work.digest===intentDigest(state.document)&&intentDigest(plan.document)===intentDigest(state.document);
  // Before phase publication, the exact admitted work is sufficient. A different
  // retired phase is historical context and is neither adopted nor modified.
  const unpublished=proof?.pipeline_operation_id!==operationId&&operation.document_revision===admission.document.revision&&action.document_revision===admission.document.revision&&intentDigest(state.document)===intentDigest(admission.document);
  if(!pipeline||operation.status!=="failed"||operation.outcome?.status!=="failed"||operation.outcome.error?.retryable!==false||operation.provider_id!=="desktop_pipeline"||operation.provider_receipt!==admission.task_id||!sealed&&!unpublished)return false;
 }
 const source=admission.source;
 if(source.continuation_id!==cursor.continuation_id||source.action_event_id!==action.event_id||source.decision_event_id!==decision.event_id||
     source.action_digest!==intentDigest(action)||source.decision_digest!==intentDigest(decision)||
     source.command_input_digest!==intentDigest(decision.payload.decision.input))return false;
 const original=await entry.originalAdmission(admission.task_id);
 if(!original||intentDigest(original)!==intentDigest(admission))return false;
 const result=creationOperationOutcomeSchema.parse(await entry.lookup(admission));
 if(!["succeeded","failed"].includes(result.status)||result.status!==operation.status||intentDigest(result)!==intentDigest(operation.outcome))return false;
 if(result.status==="succeeded"&&!result.stage_preview)for(const artifact of result.artifacts)if(!await entry.verifyOriginalFinalArtifact(artifact))return false;
 const checked=preflightSafeJsonValue(result,{maxSerializedBytes:256*1024,maxArrayItems:4096,maxDepth:64,maxNodes:65536,maxObjectKeys:2048,maxStringBytes:256*1024});
 if(!checked.ok)return false;
 const terminal=events.findLast(event=>event.payload.type==="action.observation"&&event.payload.action_event_id===action.event_id&&["succeeded","failed"].includes(event.payload.status));
 if(terminal&&(terminal.payload.type!=="action.observation"||terminal.payload.status!==result.status||intentDigest(terminal.payload.output)!==intentDigest(result)))return false;
 if(!cursor.active_action&&!terminal)return false;
 let currentHead=head;
 const append=async(payload:CreationJournalEventV2["payload"],kind:string,binding:{stage:CreationJournalEventV2["stage"];document_revision:number})=>{
  signal?.throwIfAborted();
  const fresh=await entry.sessions.get(id),latest=await entry.journal.readHead(id);
  if(fresh?.revision!==state.revision||latest?.revision!==currentHead.revision)return false;
  await abandonedAnalysis?.verify();
  const saved=await entry.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:eventId(kind),sequence:currentHead.event_count,timestamp:now(),stage:binding.stage,document_revision:binding.document_revision,payload}),currentHead.revision);
  currentHead=saved.head;return true;
 };
 const run={continuation_id:cursor.continuation_id};
 if(cursor.active_action&&!await append({type:"action.observation",...run,action_event_id:action.event_id,operation_id:action.payload.operation_id,status:result.status as "succeeded"|"failed",output:checked.value},"observation",action))return false;
 const reply=abandonedAnalysis?(result.status==="failed"?"Asset analysis failed. You can continue with a new message.":"Asset analysis completed."):decision.payload.decision.assistant_message;
 if(cursor.active_decision&&!await append({type:"assistant.response",...run,decision_event_id:decision.event_id,text:reply,verified_previews:result.status==="succeeded"?result.artifacts.slice(0,32):[]},"response",decision))return false;
 return append({type:"continuation.finish",...run,reason:result.status==="failed"?"failed":"completed"},"finish",{stage:state.session.current_stage,document_revision:state.document.revision});
}

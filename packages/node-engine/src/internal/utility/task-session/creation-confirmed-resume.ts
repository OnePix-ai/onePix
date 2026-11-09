import type {CreationStateV2} from "@onepix/application";
import type {DesktopCreationEntry} from "./creation-entry.js";
import type {CreationJournalEventV2} from "@onepix/agent-contracts";
import {intentDigest} from "./creation-intent.js";
/** Producer reviews retain their own checkpoint/work proof instead of a rough-cut derivation. */
async function confirmedProducerResume(entry:Pick<DesktopCreationEntry,"sessions"|"journal"|"originalAdmission"|"dependencies">,id:string,state:CreationStateV2,signal?:AbortSignal){
 const proof=state.pipeline_stage_review;
 if(!proof||!entry.dependencies.producerStageResume||state.session.phase!=="working"||state.session.pending_review||proof.work.id!==state.document.id||proof.work.revision!==state.document.revision||proof.work.digest!==intentDigest(state.document)||
     !state.session.confirmations.some(review=>review.id===proof.phase_id&&review.stage===proof.stage&&review.document_revision===proof.work.revision))return;
 const operation=state.operations.find(value=>value.id===proof.operation_id);
 if(!operation?.dispatched_at||!["running","dispatched"].includes(operation.status)||operation.cancel_requested_at||operation.input_digest!==proof.request_digest||
     state.operations.some(value=>value.id!==operation.id&&["prepared","dispatched","running","unknown"].includes(value.status)||value.provider_calls?.some(call=>call.status==="unknown"||call.status==="dispatched")))return;
 const original=await entry.originalAdmission(proof.task_id),run=await entry.dependencies.tasks.loadRun(proof.task_id),review=run?.review;
 if(!original||original.task_session_id!==id||original.task_id!==proof.task_id||original.operation_id!==operation.id||original.input_digest!==proof.request_digest||original.source.kind!=="stage"||"kind"in original.request||original.request.pipeline_id!==proof.pipeline_id||
     run?.task_id!==proof.task_id||run.pipeline_id!==proof.pipeline_id||run.status!=="awaiting_review"||run.origin?.kind!=="creation"||run.origin.task_session_id!==id||run.origin.operation_id!==operation.id||
     !review||review.phase_id!==proof.phase_id||review.stage!==proof.stage||review.request_digest!==proof.request_digest||review.checkpoint_digest!==proof.checkpoint_digest||review.work.id!==proof.work.id||review.work.revision!==proof.work.revision)return;
 const head=await entry.journal.readHead(id),cursor=head?.continuation,source=original.source;
 if(!head||cursor?.status!=="active"||cursor.active_request||cursor.active_compaction||cursor.unknown_compaction||cursor.conversation||cursor.phase_feedback||cursor.continuation_id!==source.continuation_id||
     cursor.active_action?.event_id!==source.action_event_id||cursor.active_action.operation_id!==operation.id||cursor.active_decision?.event_id!==source.decision_event_id)return;
 const events:CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>events.push(event));
 const action=events.find(event=>event.event_id===source.action_event_id),decision=events.find(event=>event.event_id===source.decision_event_id);
 if(action?.payload.type!=="action.intent"||action.payload.operation_id!==operation.id||action.payload.decision_event_id!==source.decision_event_id||decision?.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||
     source.action_digest!==intentDigest(action)||source.decision_digest!==intentDigest(decision)||events.some(event=>event.sequence>action.sequence&&event.payload.type==="control.notice"&&event.payload.text==="The user cancelled future progression."))return;
 signal?.throwIfAborted();
 if((await entry.sessions.get(id))?.revision!==state.revision||(await entry.journal.readHead(id))?.revision!==head.revision)return;
 return proof.task_id;
}
/** Read-only routing proof. The explicit resume still revalidates the native
 * phase/derivation authority before touching the original coordinator run. */
export async function confirmedCreationResume(entry:Pick<DesktopCreationEntry,"sessions"|"journal"|"originalAdmission"|"dependencies">,id:string,signal?:AbortSignal):Promise<string|undefined>{
 signal?.throwIfAborted();
 const state=await entry.sessions.get(id),phase=state?.production_phase,proof=phase?.proof;
 if(state){const producer=await confirmedProducerResume(entry,id,state,signal);if(producer)return producer;}
 if(!state||state.session.phase!=="working"||state.session.pending_review||!phase?.checkpoint||!proof||!entry.dependencies.phaseResume||
     phase.review.stage!=="rough_cut"||phase.review.document_revision!==state.document.revision||
     !state.session.confirmations.some(review=>review.id===phase.review.id&&review.stage===phase.review.stage&&review.document_revision===state.document.revision))return;
 const current=phase.derivations?.at(-1)?.proof.to??{revision:proof.prepared_document_revision,digest:proof.prepared_document_digest};
 if(current.revision!==state.document.revision||current.digest!==intentDigest(state.document)||intentDigest(phase.checkpoint)!==proof.checkpoint_digest)return;
 const operation=state.operations.find(value=>value.id===proof.pipeline_operation_id);
 if(!operation?.dispatched_at||!["running","dispatched"].includes(operation.status)||operation.cancel_requested_at||operation.input_digest!==proof.request_digest||
     state.operations.some(value=>value.id!==operation.id&&["prepared","dispatched","running","unknown"].includes(value.status)||value.provider_calls?.some(call=>call.status==="unknown"||call.status==="dispatched")))return;
 const original=await entry.originalAdmission(proof.task_id),run=await entry.dependencies.tasks.loadRun(proof.task_id),review=run?.review;
 if(!original||original.task_session_id!==id||original.task_id!==proof.task_id||original.operation_id!==operation.id||original.input_digest!==proof.request_digest||original.source.kind!=="stage"||
     run?.status!=="awaiting_review"||run.origin?.kind!=="creation"||run.origin.task_session_id!==id||run.origin.operation_id!==operation.id||
     !review||review.phase_id!==proof.phase_id||review.stage!==phase.review.stage||review.request_digest!==proof.request_digest||review.checkpoint_digest!==proof.checkpoint_digest||review.work.id!==state.document.id||review.work.revision!==proof.prepared_document_revision)return;
 const head=await entry.journal.readHead(id),cursor=head?.continuation,source=original.source;
 if(!head||cursor?.status!=="active"||cursor.active_request||cursor.active_compaction||cursor.unknown_compaction||cursor.conversation||cursor.phase_feedback||
     cursor.continuation_id!==source.continuation_id||cursor.active_action?.event_id!==source.action_event_id||cursor.active_action.operation_id!==operation.id||cursor.active_decision?.event_id!==source.decision_event_id)return;
 const events:CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>events.push(event));
 const action=events.find(event=>event.event_id===source.action_event_id),decision=events.find(event=>event.event_id===source.decision_event_id);
 if(action?.payload.type!=="action.intent"||action.payload.operation_id!==operation.id||action.payload.decision_event_id!==source.decision_event_id||
     decision?.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||source.action_digest!==intentDigest(action)||source.decision_digest!==intentDigest(decision)||
     events.some(event=>event.sequence>action.sequence&&event.payload.type==="control.notice"&&event.payload.text==="The user cancelled future progression."))return;
 signal?.throwIfAborted();
 if((await entry.sessions.get(id))?.revision!==state.revision||(await entry.journal.readHead(id))?.revision!==head.revision)return;
 return proof.task_id;
}

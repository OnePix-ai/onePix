import {taskOwnershipScope} from "@onepix/domain";
import {FileAssetAdoptionStore,FileWorkspaceOwnerStore} from "@onepix/persistence";
import {creationAdmissionIdentity,creationAdmissionAuthorization,assetWorkspaceCommandSchema,type CreationJournalEventV2} from "@onepix/agent-contracts";
import {currentCreationIntent,intentDigest} from "./creation-intent.js";
import type {DesktopCreationEntry} from "./creation-entry.js";

/** The stage task is fixed before preparation; no alternate task can own its dispatch. */
export const creationStageTaskId=(task_session_id:string,operation_id:string)=>`task_${intentDigest({task_session_id,operation_id}).slice(0,26)}`;
/** Read-only eligibility, never a provider outcome or a dispatch authorization.
 * The command must hold the session execution lease and recheck this evidence
 * before appending reconciliation. Stage admission is immutable and precedes
 * every operations.prepare/execute/kernel.submit path. */
export const cancelledUnadmittedPipeline=(entry:DesktopCreationEntry,id:string)=>cancelledUnadmittedAction(entry,id,"pipeline.execute");
/** Adoption target writes always follow its durable reservation. A cancelled
 * preflight with no reservation has no target effects, even with time charged. */
export const cancelledUnadmittedAssetAdoption=(entry:DesktopCreationEntry,id:string)=>cancelledUnadmittedAction(entry,id,"assets.adopt");
async function cancelledUnadmittedAction(entry:DesktopCreationEntry,id:string,tool:"pipeline.execute"|"assets.adopt"){
 const head=await entry.journal.readHead(id),cursor=head?.continuation,state=await entry.sessions.get(id);
 if(!head||!state||cursor?.status!=="cancelled"||cursor.conversation||cursor.phase_feedback||cursor.unknown_compaction||state.session.pending_review||state.session.task_session_id!==id)return;
 if(state.operations.some(row=>["prepared","dispatched","running","unknown"].includes(row.status)||["running","unknown"].includes((row.late_outcome??row.outcome)?.status??"")||row.status==="cancelled"&&row.dispatched_at!==undefined&&!["succeeded","failed","cancelled"].includes((row.late_outcome??row.outcome)?.status??"")||row.provider_calls?.some(call=>["dispatched","unknown"].includes(call.status))))return;
 const events:CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>events.push(event));
 if(events.length!==head.event_count)return;
 const pending=events.filter(action=>action.payload.type==="action.intent"&&!events.some(event=>event.sequence>action.sequence&&(event.payload.type==="action.observation"||event.payload.type==="action.reconciliation")&&["succeeded","failed"].includes(event.payload.status)&&event.payload.action_event_id===action.event_id&&event.payload.operation_id===(action.payload.type==="action.intent"?action.payload.operation_id:undefined)&&event.payload.continuation_id===(action.payload.type==="action.intent"?action.payload.continuation_id:undefined)));
 if(pending.length!==1)return;
 const action=pending[0]!;if(action.payload.type!=="action.intent"||action.payload.conversation_id!==undefined||action.payload.continuation_id!==cursor.continuation_id||action.document_revision!==state.document.revision||action.stage!==state.session.current_stage)return;
 const decision=events.find(event=>event.event_id===(action.payload.type==="action.intent"?action.payload.decision_event_id:undefined));
 if(decision?.payload.type!=="model.decision"||decision.payload.conversation_id!==undefined||decision.payload.continuation_id!==cursor.continuation_id||decision.payload.decision.type!=="command"||decision.payload.decision.tool.id!==tool||decision.payload.decision.tool.version!=="1.0.0"||decision.sequence>=action.sequence||decision.document_revision!==action.document_revision||decision.stage!==action.stage)return;
 const request=events.find(event=>event.event_id===(decision.payload.type==="model.decision"?decision.payload.request_event_id:undefined));
 if(request?.payload.type!=="model.request"||request.payload.conversation_id!==undefined||request.payload.continuation_id!==cursor.continuation_id||request.sequence>=decision.sequence||request.document_revision!==action.document_revision||request.stage!==action.stage)return;
 const after=events.filter(event=>event.sequence>action.sequence).filter(event=>!(tool==="assets.adopt"&&(event.payload.type==="execution.time.reserve"||event.payload.type==="execution.time.settle")&&event.payload.continuation_id===cursor.continuation_id&&event.payload.call_event_id===action.event_id));
 if(after.length!==2||after[0]?.payload.type!=="control.notice"||after[0].payload.text!=="The user cancelled future progression."||after[1]?.payload.type!=="continuation.cancel"||after[1].payload.continuation_id!==cursor.continuation_id||after[1].payload.reason!=="user_cancelled"||tool==="pipeline.execute"&&cursor.execution_time?.reservations.some(row=>row.kind==="tool"&&row.call_event_id===action.event_id))return;
 const initial=await entry.initializations.get(id),intent=await currentCreationIntent(entry,id,cursor.continuation_id),authority=intent?.grant??initial;
 if(!initial||!authority||authority.task_session_id!==id||authority.scope!==state.session.scope||authority.project_id!==state.session.project_id||authority.document.id!==state.document.id)return;
 const {schema_version:_schema,identity_digest,created_at:_at,...original}=initial;
 if(intentDigest(original)!==identity_digest)return;
 const owner=await new FileWorkspaceOwnerStore(entry.dependencies.root).get(id),metadata=await entry.dependencies.metadata.get(id);
 if(!owner||owner.revoked||owner.session_id!==id||owner.original_sha256!==initial.identity_digest||owner.source!=="initialization"||owner.source_operation_id!==initial.operation_id||owner.scope.kind!==state.session.scope||(owner.scope.kind==="project"?owner.scope.project_id:undefined)!==state.session.project_id||!metadata||metadata.task_session_id!==id||taskOwnershipScope(metadata).kind!==state.session.scope||metadata.project_id!==state.session.project_id)return;
 const operation=action.payload.operation_id,task=creationStageTaskId(id,operation);
 if(state.operations.some(row=>row.id===operation||row.provider_receipt===task)||state.receipts.some(row=>row.operation_id===operation)||metadata.run_task_ids.includes(task))return;
 if(tool==="assets.adopt"){
  const command=assetWorkspaceCommandSchema.safeParse(decision.payload.decision.input);if(!command.success||command.data.operation!=="adopt")return;
  const key=intentDigest({task_session_id:id,operation_id:operation}),adoption=`asset_adopt_${intentDigest({task:`agtask_${intentDigest(id).slice(0,32)}`,key}).slice(0,40)}`;
  if(await new FileAssetAdoptionStore(entry.dependencies.root).load(adoption))return;
 }else if(await entry.admissions.get(operation)||await entry.admissions.getForTask(task)||await entry.dependencies.workspaces.load(task)||await entry.dependencies.tasks.loadRun(task)||await entry.dependencies.tasks.loadMetadata(task)||(await entry.dependencies.artifacts.list(task)).length)return;
 const latest=await entry.journal.readHead(id),current=await entry.sessions.get(id);
 if(latest?.revision!==head.revision||current?.revision!==state.revision||intentDigest(current.document)!==intentDigest(state.document))return;
 return {head,state,action,decision,task_id:task,reason:tool==="assets.adopt"?"creation_asset_adoption_not_admitted":"creation_pipeline_not_admitted"};
}

/** Original terminal cancellation proof for an admitted production action. */
export async function cancelledAdmittedPipeline(entry:DesktopCreationEntry,id:string){
 const head=await entry.journal.readHead(id),cursor=head?.continuation,state=await entry.sessions.get(id);
 if(!head||!state||cursor?.status!=="cancelled"||cursor.conversation||cursor.phase_feedback||cursor.active_request||cursor.active_compaction||cursor.unknown_compaction||state.session.task_session_id!==id)return;
 if(state.operations.some(row=>["prepared","dispatched","running","unknown"].includes(row.status)||["running","unknown"].includes((row.late_outcome??row.outcome)?.status??"")||row.status==="cancelled"&&row.dispatched_at!==undefined&&!["succeeded","failed","cancelled"].includes((row.late_outcome??row.outcome)?.status??"")||row.provider_calls?.some(call=>["dispatched","unknown"].includes(call.status))))return;
 const events:CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>events.push(event));if(events.length!==head.event_count)return;
 const terminal=new Set(events.flatMap(event=>{const p=event.payload;return(p.type==="action.observation"||p.type==="action.reconciliation")&&["succeeded","failed"].includes(p.status)?[p.action_event_id]:[];}));
 const pending=events.filter(event=>event.payload.type==="action.intent"&&!terminal.has(event.event_id));if(pending.length!==1)return;
 const action=pending[0]!;if(action.payload.type!=="action.intent"||action.payload.conversation_id!==undefined||action.payload.continuation_id!==cursor.continuation_id||action.document_revision!==state.document.revision||(action.stage!==state.session.current_stage&&!state.session.pending_review))return;
 const operationId=action.payload.operation_id,decision=events.find(event=>event.event_id===(action.payload.type==="action.intent"?action.payload.decision_event_id:undefined));
 if(decision?.payload.type!=="model.decision"||decision.payload.conversation_id!==undefined||decision.payload.continuation_id!==cursor.continuation_id||decision.payload.decision.type!=="command"||decision.payload.decision.tool.id!=="pipeline.execute"||decision.payload.decision.tool.version!=="1.0.0"||decision.sequence>=action.sequence||decision.document_revision!==action.document_revision||decision.stage!==action.stage)return;
 const originalRequest=events.find(event=>event.event_id===(decision.payload.type==="model.decision"?decision.payload.request_event_id:undefined));
 if(originalRequest?.payload.type!=="model.request"||originalRequest.payload.conversation_id!==undefined||originalRequest.payload.continuation_id!==cursor.continuation_id||originalRequest.sequence>=decision.sequence||originalRequest.document_revision!==action.document_revision||originalRequest.stage!==action.stage)return;
 const notice=events.findLast(event=>event.sequence>action.sequence&&event.payload.type==="control.notice"&&event.payload.text==="The user cancelled future progression.");
 if(!notice||!events.some(event=>event.sequence>notice.sequence&&event.payload.type==="continuation.cancel"&&event.payload.continuation_id===cursor.continuation_id&&event.payload.reason==="user_cancelled"))return;
 const task=creationStageTaskId(id,operationId),admission=await entry.admissions.get(operationId),indexed=await entry.admissions.getForTask(task);
 if(!admission||admission.source?.kind!=="stage"||admission.task_session_id!==id||admission.task_id!==task||admission.operation_id!==operationId||!indexed||indexed.identity_digest!==admission.identity_digest||intentDigest(indexed)!==intentDigest(admission)||"kind"in admission.request||!["short-drama","asset-preparation","series-production"].includes(admission.request.pipeline_id)||admission.scope!==state.session.scope||admission.project_id!==state.session.project_id||intentDigest(admission.document)!==intentDigest(state.document)||admission.input_digest!==intentDigest(admission.request)||admission.identity_digest!==intentDigest(creationAdmissionIdentity(admission)))return;
 const source=admission.source;
 if(source.continuation_id!==cursor.continuation_id||source.action_event_id!==action.event_id||source.decision_event_id!==decision.event_id||source.action_digest!==intentDigest(action)||source.decision_digest!==intentDigest(decision)||source.command_input_digest!==intentDigest(decision.payload.decision.input))return;
 const operation=state.operations.find(row=>row.id===operationId),outcome=operation?.late_outcome??operation?.outcome;
 if(!operation||operation.status!=="cancelled"||!operation.cancel_requested_at||outcome?.status!=="cancelled"||outcome.provider_receipt!==undefined&&outcome.provider_receipt!==task||operation.provider_id!=="desktop_pipeline"||operation.provider_receipt!==task||operation.input_digest!==admission.input_digest||operation.admission_digest!==admission.identity_digest||operation.document_revision!==admission.document.revision||operation.input_revision!==admission.input_revision||operation.capability!==admission.request.pipeline_id||intentDigest(operation.resource_versions)!==intentDigest(admission.document.resource_bindings)||intentDigest(operation.authorization)!==intentDigest(creationAdmissionAuthorization(admission)))return;
 // A cancelled producer keeps its last preview available. Only its exact
 // terminal owner may retire that review when an explicit new intent arrives.
 if(state.session.pending_review){
  const review=state.session.pending_review,proof=state.pipeline_stage_review;
  if(!proof||state.session.phase!=="awaiting_review"||proof.pipeline_id!==admission.request.pipeline_id||proof.operation_id!==operationId||proof.task_id!==task||proof.request_digest!==admission.input_digest||proof.phase_id!==review.id||proof.stage!==review.stage||proof.stage!==state.session.current_stage||proof.work.id!==state.document.id||proof.work.revision!==state.document.revision||proof.work.digest!==intentDigest(state.document)||review.document_revision!==proof.work.revision)return;
 }
 const run=await entry.dependencies.tasks.loadRun(task),workspace=await entry.dependencies.workspaces.load(task),metadata=await entry.dependencies.metadata.get(id),initial=await entry.initializations.get(id);
 if(!run||run.status!=="cancelled"||run.task_id!==task||run.origin?.kind!=="creation"||run.origin.operation_id!==operationId||run.origin.task_session_id!==id||run.pipeline_id!==admission.request.pipeline_id||run.pipeline_version!==admission.request.pipeline_version||!workspace||workspace.task_id!==task||workspace.project_id!==admission.project_id||!metadata||metadata.task_session_id!==id||metadata.project_id!==admission.project_id||taskOwnershipScope(metadata).kind!==admission.scope||!metadata.run_task_ids.includes(task)||!initial||initial.task_session_id!==id||initial.scope!==admission.scope||initial.project_id!==admission.project_id||initial.document.id!==state.document.id)return;
 const {schema_version:_schema,identity_digest,created_at:_at,...original}=initial;if(intentDigest(original)!==identity_digest)return;
 const owner=await new FileWorkspaceOwnerStore(entry.dependencies.root).get(id);
 if(!owner||owner.revoked||owner.session_id!==id||owner.original_sha256!==initial.identity_digest||owner.source!=="initialization"||owner.source_operation_id!==initial.operation_id||owner.scope.kind!==state.session.scope||(owner.scope.kind==="project"?owner.scope.project_id:undefined)!==state.session.project_id)return;
 // Only the original owner lookup may acknowledge terminal cancellation. No
 // request is submitted, resumed, cancelled or rewritten by this projection.
 const outputOwner=admission.workspace_output_owner;if(!outputOwner||outputOwner.task_session_id!==owner.session_id||outputOwner.task_id!==owner.task_id||outputOwner.original_sha256!==owner.original_sha256)return;
 const observed=await entry.lookup(admission);if(observed.status!=="cancelled"||observed.provider_receipt!==task)return;
 const latest=await entry.journal.readHead(id),current=await entry.sessions.get(id);
 if(latest?.revision!==head.revision||current?.revision!==state.revision||intentDigest(current.document)!==intentDigest(state.document))return;
 return{head,state,action,decision,task_id:task,reason:"creation_production_pipeline_cancelled"};
}

import {taskOwnershipScope} from "@onepix/domain";
import {creationAdmissionAuthorization,creationAdmissionIdentity,type AgentSessionV1,type CreationAdmissionV2,type CreationIntentGrantV2} from "@onepix/agent-contracts";
import {FileAgentSessionStore} from "@onepix/persistence";
import type {CreationStateV2} from "@onepix/application";
import type {TaskRunV1,TaskSessionV1} from "@onepix/domain";
import type {DesktopCreationEntry} from "./creation-entry.js";
import {approvedTaskId} from "./creation-plan-entry.js";
import {currentCreationIntent,intentDigest} from "./creation-intent.js";

/** Authenticated originals only. A missing planning result is never itself an origin proof. */
export function completedStandaloneApprovalProof(current:TaskSessionV1,grant:CreationIntentGrantV2,admission:CreationAdmissionV2,state:CreationStateV2,run:TaskRunV1,agent:AgentSessionV1):boolean{
 const source=admission.source,original=grant.original_metadata;
 if(source.kind!=="approved_plan"||source.planning_origin!=="standalone"||"kind"in admission.request||
  admission.parent_allowance||admission.workspace_output_owner||admission.intent_journal_revision!==null||
  current.current_planning_operation_id||original.current_planning_operation_id||!current.current_agent_session_id||
  current.current_agent_session_id!==source.bundle.agent_session_id||original.current_agent_session_id!==current.current_agent_session_id||
  original.agent_session_ids.at(-1)!==current.current_agent_session_id||intentDigest(current.agent_session_ids)!==intentDigest(original.agent_session_ids)||
  grant.original_owner.source!=="admission"||grant.original_owner.operation_id!==admission.operation_id||grant.original_owner.identity_digest!==admission.identity_digest||
  grant.task_session_id!==current.task_session_id||original.task_session_id!==current.task_session_id||admission.task_session_id!==current.task_session_id||
  original.output_policy!==current.output_policy||taskOwnershipScope(original).kind!==admission.scope||taskOwnershipScope(current).kind!==admission.scope||grant.scope!==admission.scope||state.session.scope!==admission.scope||
  original.project_id!==admission.project_id||current.project_id!==admission.project_id||grant.project_id!==admission.project_id||state.session.project_id!==admission.project_id||
  grant.document.id!==admission.document.id||state.document.id!==admission.document.id||state.session.task_session_id!==current.task_session_id||
  intentDigest(state.session.execution_policy)!==intentDigest(grant.execution_policy)||
  admission.identity_digest!==intentDigest(creationAdmissionIdentity(admission))||admission.input_digest!==intentDigest(admission.request)||
  approvedTaskId(source.bundle.bundle_digest)!==admission.task_id||admission.operation_id!==`plan_${intentDigest(admission.task_id).slice(0,40)}`||
  admission.task_session_id!==`task_session_${intentDigest(admission.task_id).slice(0,26)}`||
  source.bundle.execution_request.kind!==admission.request.pipeline_id||intentDigest(source.bundle.execution_request.input)!==intentDigest(admission.request.input)||
  !agent.bundle||agent.agent_session_id!==source.bundle.agent_session_id||agent.status!=="started"||agent.approval_id!==source.approval_id||agent.pipeline_task_id!==admission.task_id||
  intentDigest(agent.bundle)!==intentDigest(source.bundle)||
  original.run_task_ids.at(-1)!==admission.task_id||intentDigest(current.run_task_ids)!==intentDigest(original.run_task_ids))return false;
 const operation=state.operations.find(row=>row.id===admission.operation_id);
 if(state.operations[0]?.id!==admission.operation_id||!operation||operation.status!=="succeeded"||operation.outcome?.status!=="succeeded"||
  operation.cancel_requested_at||operation.late_outcome||operation.provider_id!=="desktop_pipeline"||operation.provider_receipt!==admission.task_id||
  operation.input_digest!==admission.input_digest||operation.input_revision!==admission.input_revision||operation.document_revision!==admission.document.revision||
  operation.capability!==admission.request.pipeline_id||intentDigest(operation.resource_versions)!==intentDigest(admission.document.resource_bindings)||
  intentDigest(operation.authorization)!==intentDigest(creationAdmissionAuthorization(admission))||
  state.operations.some(row=>row.cancel_requested_at||row.status!=="succeeded"||row.outcome?.status!=="succeeded"||row.provider_calls?.some(call=>call.status==="unknown"||call.status==="dispatched"))||
  run.task_id!==admission.task_id||run.status!=="completed"||run.pipeline_id!==admission.request.pipeline_id||run.pipeline_version!==admission.request.pipeline_version||
  run.origin?.kind!=="creation"||run.origin.operation_id!==admission.operation_id||run.origin.task_session_id!==current.task_session_id)return false;
 const approvalOperation=`approve_${intentDigest(admission.operation_id)}`,receipt=state.receipts.find(row=>row.operation_id===approvalOperation);
 const execution_policy={schema_version:1,mode:"plan_review",approved_plan_revision:source.plan_revision};
 return receipt!==undefined&&receipt.document_revision===admission.document.revision&&
  receipt.command_identity===intentDigest({kind:"set_policy",task_session_id:current.task_session_id,operation_id:approvalOperation,execution_policy})&&
  !state.receipts.some(row=>row.operation_id.startsWith("approve_")&&row.revision>receipt.revision);
}

/** Retire only the exact completed historical plan named by this activated fresh user intent. */
export async function canRetireStandaloneApproval(entry:DesktopCreationEntry,current:TaskSessionV1):Promise<boolean>{
 if(!current.current_agent_session_id||current.current_planning_operation_id)return false;
 const head=await entry.journal.readHead(current.task_session_id);
 const active=await currentCreationIntent(entry,current.task_session_id);
 if(!active||active.grant.original_owner.source!=="admission")return false;
 const admission=await entry.admissions.get(active.grant.original_owner.operation_id),state=await entry.sessions.get(current.task_session_id);
 if(!admission||!state)return false;
 const agents=new FileAgentSessionStore(entry.dependencies.root),agent=await agents.get(current.current_agent_session_id),run=await entry.dependencies.tasks.loadRun(admission.task_id);
 if(!agent||!run||!completedStandaloneApprovalProof(current,active.grant,admission,state,run,agent))return false;
 let cancelled=false;
 await entry.journal.visit(current.task_session_id,event=>{if(event.sequence>active.activation.sequence&&event.payload.type==="control.notice"&&event.payload.text==="The user cancelled future progression.")cancelled=true;});
 const latest=await currentCreationIntent(entry,current.task_session_id);
 if(cancelled||latest?.grant.identity_digest!==active.grant.identity_digest||latest.activation.event_id!==active.activation.event_id||
  (await entry.sessions.get(current.task_session_id))?.revision!==state.revision)return false;
 const latestAgent=await agents.get(current.current_agent_session_id),latestRun=await entry.dependencies.tasks.loadRun(admission.task_id);
 return latestAgent!==undefined&&latestRun!==undefined&&intentDigest(latestAgent)===intentDigest(agent)&&intentDigest(latestRun)===intentDigest(run)&&
  (await entry.journal.readHead(current.task_session_id))?.revision===head?.revision;
}

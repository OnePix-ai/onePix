import {taskOwnershipScope} from "@onepix/domain";
import {createHash} from "node:crypto";
import {canonicalCreationValue,checkCreationCommitAdmission,CreationOperationService,CreationSessionError,type ArtifactStore} from "@onepix/application";
import {creationAdmissionAuthorization,creationAdmissionIdentity,type CreationAdmissionV2} from "@onepix/agent-contracts";
import type {DesktopCreationEntry} from "./creation-entry.js";
import type {DesktopPipelineRunCompositionPort} from "../composition/full-pipeline-port.js";
import {assertCreationAdmissionNotCancelled} from "./creation-cancellation.js";
import {observeCreationMediaResult,observeCreationWorkflowSubmitResult} from "./creation-provider-accounting.js";
import {NativeProductionStageStore} from "../short-drama/records.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
const localDeliveryKey="local-delivery-recovery",localDeliveryMarker={schema_version:1,kind:"short-drama-local-delivery"} as const;
function fail():never{throw Error("creation_local_production_recovery_denied");}
/** A native task-scoped capability. It is never serialized or accepted from a model request. */
export function createLocalProductionFence(){const tasks=new Set<string>();return {assertActive(taskId:string){if(!tasks.has(taskId))throw Error("local_only_fence_missing");},activate(taskId:string){tasks.add(taskId);},assertProviderAllowed(taskId:string){if(tasks.has(taskId))throw Error("local_production_provider_forbidden");}};}
export function createLocalProductionRecovery(options:{entry:()=>DesktopCreationEntry;production:Pick<DesktopPipelineRunCompositionPort,"verifyCompletedProduction"> & Partial<Pick<DesktopPipelineRunCompositionPort,"admitLocalRepair">>;fence:ReturnType<typeof createLocalProductionFence>;artifacts:ArtifactStore}){
 const stages=(admission:CreationAdmissionV2)=>new NativeProductionStageStore({admission,artifacts:options.artifacts,
  originalAdmission:taskId=>options.entry().originalAdmission(taskId)});
 const native=async(signal:AbortSignal)=>{signal.throwIfAborted();const admission=options.entry().recoveryAdmission();if(!admission)fail();await checkCreationCommitAdmission(admission);signal.throwIfAborted();};
 const read=async(admission:CreationAdmissionV2,signal:AbortSignal)=>{
  await native(signal);const entry=options.entry(),current=await entry.originalAdmission(admission.task_id),run=await entry.dependencies.tasks.loadRun(admission.task_id);
  if(!same(current,admission)||"kind" in admission.request||admission.batch_parent||admission.batch_budget_owner||admission.series_parent||admission.identity_digest!==hash(creationAdmissionIdentity(admission))||admission.input_digest!==hash(admission.request)||!run||!["failed","interrupted"].includes(run.status)||run.origin?.kind!=="creation"||run.origin.operation_id!==admission.operation_id||run.origin.task_session_id!==admission.task_session_id||run.pipeline_id!==admission.request.pipeline_id||run.pipeline_version!==admission.request.pipeline_version)fail();
  const drama=admission.request.pipeline_id==="short-drama";
  if(drama?!["approved_plan","stage","direct"].includes(admission.source.kind):admission.request.pipeline_id!=="standard"||admission.source.kind!=="direct")fail();
  const [state,metadata,workspace,task,snapshot,head]=await Promise.all([entry.sessions.get(admission.task_session_id),entry.dependencies.metadata.get(admission.task_session_id),entry.dependencies.workspaces.load(admission.task_id),entry.dependencies.tasks.loadMetadata(admission.task_id),entry.dependencies.savedSnapshots?.loadForTask(admission.task_id),entry.journal.readHead(admission.task_session_id)]),operation=state?.operations.find(value=>value.id===admission.operation_id);
  if(!state||!metadata||!workspace||metadata.output_policy!==workspace.output_policy||metadata.project_id!==workspace.project_id||taskOwnershipScope(workspace).kind!==admission.scope||workspace.project_id!==admission.project_id||state.session.scope!==admission.scope||state.session.project_id!==admission.project_id||state.session.phase!=="working"||state.session.pending_review||!operation?.dispatched_at||operation.cancel_requested_at||!["failed","unknown","running","dispatched"].includes(operation.status)||operation.provider_id!=="desktop_pipeline"||operation.provider_receipt!==admission.task_id||operation.input_digest!==admission.input_digest||!same(operation.authorization,creationAdmissionAuthorization(admission))||!task||task.created_at!==run.created_at||!same(task.input,admission.request.input)||!snapshot||!admission.provider_snapshot||snapshot.snapshot_id!==admission.provider_snapshot.id||hash(snapshot)!==admission.provider_snapshot.digest)fail();
  const calls=operation.provider_calls;if(!calls?.length||!calls.some(call=>call.capability==="video")||calls.some(call=>call.provider_task_id!==admission.task_id||call.status!=="succeeded"||!call.result_ref)||state.operations.some(row=>row.id!==operation.id&&row.provider_calls?.some(call=>call.provider_task_id===admission.task_id)))fail();
  const policy=state.session.execution_policy;
  if(drama){
   if(metadata.kind!=="agent"||metadata.run_task_ids.at(-1)!==admission.task_id||state.operations.at(-1)?.id!==operation.id||
      !same(await entry.sessions.store.getDocument(admission.task_session_id,admission.document.revision),admission.document)||
      state.operations.some(row=>row.id!==operation.id&&(["prepared","dispatched","running","unknown"].includes(row.status)||
        row.provider_calls?.some(call=>["dispatched","unknown"].includes(call.status)))))fail();
   const source=admission.source;
   if(source.kind==="approved_plan"){
    if(policy.mode!=="plan_review"||policy.approved_plan_revision!==source.plan_revision||!entry.dependencies.approved?.verifyResume)fail();
    await entry.dependencies.approved.verifyResume(admission);
   }else if(source.kind==="stage"){
    if(!same(policy,source.execution_policy))fail();
   }else if(policy.mode!=="direct"||policy.submitted_input_revision!==operation.document_revision)fail();
   const resolve=entry.dependencies.inputs?.resolve;
   if(!resolve||new Set(calls.map(call=>call.id)).size!==calls.length)fail();
   for(const call of calls){
    const observe=call.capability==="workflow"?observeCreationWorkflowSubmitResult:observeCreationMediaResult;
    if(call.provider_snapshot_digest!==admission.provider_snapshot.digest||
       !await observe(call,async(ref,active)=>{
        const receipt=await resolve(ref,active);
        if(receipt.bytes.byteLength>1_000_000||createHash("sha256").update(receipt.bytes).digest("hex")!==ref.digest)fail();
        return receipt;
       },signal))fail();
   }
  }else if(metadata.kind!=="manual"||head?.continuation||policy.mode!=="direct"||policy.submitted_input_revision!==operation.document_revision)fail();
  await assertCreationAdmissionNotCancelled(admission,entry.journal);
  const cancellation=`control_${hash(`cancel_${hash(admission.task_id).slice(0,40)}`)}`;await entry.journal.visit(admission.task_session_id,event=>{if(event.event_id===cancellation&&event.payload.type==="control.notice")fail();});
  if(!entry.dependencies.productionPhase)fail();const plan=await entry.dependencies.productionPhase.verify(admission,state,"recovery",signal);if(!same(plan,state.production_phase?.production))fail();
  const proof=await options.production.verifyCompletedProduction(admission.task_id,signal);
  if(proof.task_id!==admission.task_id||proof.admission_digest!==hash(admission)||proof.state_revision!==state.revision||proof.provider_calls_digest!==hash(calls)||proof.work_digest!==hash(state.document))fail();
  await native(signal);return {entry,run,state,operation,metadata,workspace,task,snapshot,head,proof,drama};
 };
 return {async isLocalOnly(admission:CreationAdmissionV2,signal:AbortSignal){
  if("kind" in admission.request||admission.request.pipeline_id!=="short-drama")return false;
  const original=await stages(admission).readSnapshot(localDeliveryKey,signal);
  if(original===undefined)return false;
  if(!same(original,localDeliveryMarker))fail();
  options.fence.activate(admission.task_id);
  return true;
 },async resumeOwner(admission:CreationAdmissionV2,signal:AbortSignal){
  for(let attempt=0;attempt<8;attempt++){
   const before=await read(admission,signal),reopen=["failed","unknown"].includes(before.operation.status);
   const service=new CreationOperationService({admission:before.entry.recoveryAdmission(),store:before.entry.sessions.store,clock:before.entry.dependencies.clock,port:{id:"desktop_pipeline",supports_idempotency_lookup:false,submit:async()=>fail(),lookup:async()=>({status:"unknown"})},authorization:{resolve:async()=>({scope:admission.scope,...(admission.project_id?{project_id:admission.project_id}:{}),capabilities:[before.operation.capability],...creationAdmissionAuthorization(admission)})},verifyProviderPhase:async(state)=>before.entry.dependencies.productionPhase!.verify(admission,state,"recovery",signal)});
   try{
    await service.beginCompletedProviderRecovery({task_session_id:admission.task_session_id,operation_id:admission.operation_id,provider_task_id:admission.task_id},async(state)=>{const active=await read(admission,signal);if(!same(active.state,state)||!same(active.proof,before.proof)||!same(active.run,before.run)||!same(active.head,before.head)||!same(active.metadata,before.metadata)||!same(active.snapshot,before.snapshot)||!same(active.workspace,before.workspace)||!same(active.task,before.task))fail();});
    const after=await read(admission,signal),expectedRevision=before.state.revision+(reopen?1:0);
    if(after.state.revision!==expectedRevision||!['running','dispatched'].includes(after.operation.status)||!same(after.run,before.run)||!same(after.operation.provider_calls,before.operation.provider_calls)||!same(after.state.document,before.state.document)||!same(after.state.parent_allowance,before.state.parent_allowance)||!same(after.metadata,before.metadata)||!same(after.workspace,before.workspace)||!same(after.task,before.task)||!same(after.snapshot,before.snapshot)||!same(after.head,before.head)||after.proof.checkpoint_digest!==before.proof.checkpoint_digest||after.proof.context_digest!==before.proof.context_digest)fail();
    await native(signal);
    // The original completion observer can outlive this process and must retain the same local-only restriction.
    if(after.drama)await stages(admission).retain(localDeliveryKey,localDeliveryMarker,signal);
    await native(signal);options.fence.activate(admission.task_id);
    if(!after.drama)await options.production.admitLocalRepair?.(admission.task_id,signal);
    return;
   }catch(error){if(!(error instanceof CreationSessionError)||error.code!=="REVISION_CONFLICT"||attempt===7)throw error;}
  }
 }};
}

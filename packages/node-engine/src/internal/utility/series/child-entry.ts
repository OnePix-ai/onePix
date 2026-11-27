import {creationDocumentSchema,episodeInputSnapshotSchema,resourceRefSchema,taskSessionSchema,type ResourceRef,type SeriesRunNodeV1,type ExecutionPolicyV1,creationStageSchema} from "@onepix/domain";
import {creationDirectInputSchema,creationAdmissionAuthorization,type CreationAdmissionV2} from "@onepix/agent-contracts";
import {deriveSeriesChildRequest,sealSeriesExecutionPlan,seriesProductionInputSchema,type SeriesChildRequestV1,type SeriesChildObservationV1} from "@onepix/application";
import {assetPreparationPipelineOutputSchema,shortDramaPipelineOutputSchema} from "@onepix/pipelines";
import type {TaskResourceStore} from "@onepix/persistence";
import type {DesktopCreationEntry} from "../task-session/creation-entry.js";
import type {NativeSeriesPlanStore} from "./plan-store.js";
import type {NativeSeriesChildAuthority} from "../task-session/creation-series-proof.js";
import {productionDigest,productionBytesDigest} from "../short-drama/files.js";
export function nativeSeriesChildPolicy(root:CreationAdmissionV2,revision:number):ExecutionPolicyV1 {if(root.source.kind==="stage"&&root.source.execution_policy.mode==="interactive"){const policy=root.source.execution_policy,stage=policy.auto_advance_through;return{schema_version:1,mode:"interactive",auto_advance_through:!stage||creationStageSchema.options.indexOf(stage)<creationStageSchema.options.indexOf("script")?"script":stage};}return{schema_version:1,mode:"direct",submitted_input_revision:revision};}
import type {NativeSeriesEpisodeResume} from "./episode-resume.js";

interface Options {checkpointRecovery?:Pick<NativeSeriesEpisodeResume,"canResumeCheckpoint"|"reopenCheckpoint">;publication?:{retain(admission:CreationAdmissionV2,signal:AbortSignal):Promise<ResourceRef>;verify(admission:CreationAdmissionV2,reference:ResourceRef,signal:AbortSignal):Promise<void>};entry():DesktopCreationEntry;resources:TaskResourceStore;plans(root:CreationAdmissionV2):NativeSeriesPlanStore;authority:Pick<NativeSeriesChildAuthority,"resolve">;authorizeRoot(root:CreationAdmissionV2,signal:AbortSignal,purpose:"read"|"dispatch"|"retain"|"cancel"):Promise<void>;}
const same=(a:unknown,b:unknown)=>productionDigest(a)===productionDigest(b);
/** Derives admissions and uses the existing Controller/TaskCoordinator. There is no second execution queue. */
export class NativeSeriesChildEntry {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 async prepare(rootTaskId:string,rawPlan:ResourceRef,nodeId:string,signal:AbortSignal){const entry=this.options.entry(),root=await entry.originalAdmission(rootTaskId);if(!root||root.document.work_kind!=="series"||root.scope!=="project"||!root.project_id||root.series_parent||"kind"in root.request||root.request.pipeline_id!=="series-production")throw Error("series_child_original_root");await this.options.authorizeRoot(root,signal,"dispatch");const plans=this.options.plans(root),reference=resourceRefSchema.parse(rawPlan),retained=await plans.readOriginal(reference,signal),plan=await sealSeriesExecutionPlan(retained.value),scope=seriesProductionInputSchema.parse(root.request.input),allowance=creationAdmissionAuthorization(root).parent_allowance;
  if(!same(plan.root,{task_id:root.task_id,operation_id:root.operation_id,identity_digest:root.identity_digest,admission_digest:productionDigest(root),provider_snapshot_digest:root.provider_snapshot?.digest,allowance_owner_id:allowance.owner_id})||plan.series_id!==scope.series_id||!same(plan.requested_episode_ids,scope.requested_episode_ids)||plan.max_input_bytes!==scope.max_input_bytes||!same(plan.repair_limits,scope.repair_limits))throw Error("series_child_original_plan");const node=plan.nodes.find(row=>row.id===nodeId);if(!node)throw Error("series_child_original_node");const request=await plans.readJson(node.request,signal),document=creationDocumentSchema.parse(await plans.readJson(node.document,signal)),snapshot=node.input_snapshot?episodeInputSnapshotSchema.parse(await plans.readJson(node.input_snapshot,signal)):undefined,derived=await deriveSeriesChildRequest({plan,node_id:node.id,request,document,...(snapshot?{input_snapshot:snapshot}:{})});
  const initialize=async(active:AbortSignal)=>{await this.options.authorizeRoot(root,active,"dispatch");
  const now=entry.dependencies.clock.now().toISOString(),workspace=await entry.dependencies.workspaces.load(derived.task_id);
  if(workspace){if(workspace.task_id!==derived.task_id||workspace.output_policy!==root.scope||workspace.project_id!==root.project_id)throw Error("series_child_workspace_conflict");}else{if(!entry.dependencies.workspaces.create)throw Error("series_child_workspace_unavailable");await entry.dependencies.workspaces.create({schema_version:1,task_id:derived.task_id,display_title:document.brief.title,output_policy:"project",project_id:root.project_id,created_at:now,updated_at:now});}
  const metadata=await entry.dependencies.metadata.get(derived.task_session_id);if(metadata){if(metadata.output_policy!==root.scope||metadata.project_id!==root.project_id||!metadata.run_task_ids.includes(derived.task_id))throw Error("series_child_metadata_conflict");}else await entry.dependencies.metadata.save(taskSessionSchema.parse({schema_version:1,task_session_id:derived.task_session_id,kind:"manual",phase:"draft",revision:0,display_title:document.brief.title,output_policy:"project",project_id:root.project_id,created_at:now,updated_at:now,agent_session_ids:[],run_task_ids:[derived.task_id]}),null);
  };
  const input=creationDirectInputSchema.parse({task_id:derived.task_id,task_session_id:derived.task_session_id,operation_id:derived.operation_id,scope:root.scope,project_id:root.project_id,document:derived.document,input_revision:derived.document.revision,resource_catalog_revision:root.resource_catalog_revision,provider_snapshot:root.provider_snapshot,resources:root.resources,models:root.models,budget:root.budget,parent_allowance:allowance,estimated_cost:root.estimated_cost,...(root.local_tool_policy?{local_tool_policy:root.local_tool_policy}:{}),request:derived.request,series_parent:{task_id:root.task_id,operation_id:root.operation_id,identity_digest:root.identity_digest,plan:reference,node_id:node.id}});return{root,series_id:plan.series_id,input,policy:nativeSeriesChildPolicy(root,derived.document.revision),initialize};
 }
 async verify(admission:CreationAdmissionV2,signal:AbortSignal){const root=await this.options.authority.resolve(admission,signal);await this.options.authorizeRoot(root,signal,"dispatch");return root;}
 private async terminal(admission:CreationAdmissionV2,signal:AbortSignal){const entry=this.options.entry();if((await entry.lookup(admission)).status!=="succeeded")throw Error("series_child_terminal_unavailable");const event=(await entry.dependencies.events?.read(admission.task_id))?.findLast(event=>event.kind==="pipeline"&&event.event.type==="pipeline.completed");if(event?.kind!=="pipeline"||event.event.type!=="pipeline.completed"||"kind"in admission.request)throw Error("series_child_terminal_unavailable");signal.throwIfAborted();return(admission.request.pipeline_id==="asset-preparation"?assetPreparationPipelineOutputSchema:shortDramaPipelineOutputSchema).parse(event.event.output);}
 async readCompleted(raw:ResourceRef,signal:AbortSignal){const reference=resourceRefSchema.parse(raw),entry=this.options.entry(),admission=await entry.originalAdmission(reference.task_id);if(!admission?.series_parent)throw Error("series_child_original_result");await this.options.authority.resolve(admission,signal);const data=await this.options.resources.resolve(reference,signal);if(data.mediaType!=="application/json"||data.bytes.length>1_000_000||productionBytesDigest(data.bytes)!==reference.digest)throw Error("series_child_original_result");const value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(data.bytes)),output=await this.terminal(admission,signal);const publication=value.project_publication===undefined?undefined:resourceRefSchema.parse(value.project_publication);if(this.options.publication){if(!publication)throw Error("series_child_original_publication_missing");await this.options.publication.verify(admission,publication,signal);}if(!same(value,{schema_version:1,kind:"series-child-result",node_id:admission.series_parent.node_id,plan:admission.series_parent.plan,admission_digest:productionDigest(admission),output,...(publication?{project_publication:publication}:{})}))throw Error("series_child_original_result");return{admission,output,...(publication?{project_publication:publication}:{})};}
 async lookup(root:CreationAdmissionV2,node:SeriesRunNodeV1,_derived:SeriesChildRequestV1,signal:AbortSignal):Promise<SeriesChildObservationV1>{
  await this.options.authorizeRoot(root,signal,"read");
  const entry=this.options.entry(),admission=await entry.originalAdmission(node.task_id),run=await entry.dependencies.tasks.loadRun(node.task_id);
  if(!admission)return run?{status:"unknown",reason:"Original native run has no matching admission"}:{status:"not-submitted"};
  const owner=await this.options.authority.resolve(admission,signal);
  if(!same(owner,root)||admission.task_id!==node.task_id||admission.operation_id!==node.operation_id||
     admission.task_session_id!==node.task_session_id||admission.series_parent?.node_id!==node.id||
     !same(admission.series_parent.plan,node.plan)||"kind" in admission.request)throw Error("series_child_original_node");
  if(run&&(run.task_id!==admission.task_id||run.origin?.kind!=="creation"||run.origin.operation_id!==admission.operation_id||
     run.origin.task_session_id!==admission.task_session_id||run.pipeline_id!==admission.request.pipeline_id||
     run.pipeline_version!==admission.request.pipeline_version))throw Error("series_child_original_run");
  const reason=run?.error?.code;
  if(run&&node.checkpoint_recovery&&run.status!=="awaiting_review"){
   if(await this.options.checkpointRecovery?.canResumeCheckpoint(root,node,run.status,signal))return{status:"resumable",...(reason?{reason}:{})};
   if(run.status==="failed")return{status:"failed",...(reason?{reason}:{})};
  }
  if(run?.status==="awaiting_review"&&run.review){
   const state=await entry.sessions.get(admission.task_session_id);
   if(state?.session.pending_review?.id===run.review.phase_id)return{status:"awaiting_review",stage:run.review.stage};
   if(state?.session.confirmations.some(row=>row.id===run.review!.phase_id&&row.document_revision===run.review!.work.revision))return{status:"resumable"};
   return{status:"unknown",reason:"Original child review has no current confirmation"};
  }
  if(run?.status==="interrupted"||run?.status==="failed"&&run.error?.retryable)return{status:"resumable",...(reason?{reason}:{})};
  const observed=await entry.lookup(admission);
  if(observed.status==="succeeded"){
   const output=await this.terminal(admission,signal),publication=await this.options.publication?.retain(admission,signal);
   const result=await this.options.resources.putJson(admission.task_id,{schema_version:1,kind:"series-child-result",node_id:node.id,plan:node.plan,admission_digest:productionDigest(admission),output,...(publication?{project_publication:publication}:{})},signal,async()=>{await this.options.authority.resolve(admission,signal);});
   return{status:"succeeded",result};
  }
  if(observed.status==="failed")return{status:"failed",...(observed.error?{reason:observed.error.code}:{})};
  return{status:observed.status==="running"||observed.status==="cancelled"?observed.status:"unknown"};
 }
 async dispatch(root:CreationAdmissionV2,node:SeriesRunNodeV1,derived:SeriesChildRequestV1,signal:AbortSignal){await this.options.entry().startSeriesChild(root.task_id,node.plan,node.id,signal);return this.lookup(root,node,derived,signal);}
 async recover(root:CreationAdmissionV2,node:SeriesRunNodeV1,derived:SeriesChildRequestV1,signal:AbortSignal){
  const entry=this.options.entry();
  if(node.checkpoint_recovery){
   const {checkpointRecovery}=this.options,{ownership,withSeriesEpisodeIteration}=entry.dependencies;
   if(!checkpointRecovery||!ownership)throw Error("series_checkpoint_recovery_required");
   const reopen = (active:AbortSignal) => ownership.withSession(node.task_session_id,active,session=>ownership.withTask(node.task_id,session,async current=>{
    const run=await entry.dependencies.tasks.loadRun(node.task_id);
    if(!run||!await checkpointRecovery.canResumeCheckpoint(root,node,run.status,current))throw Error("series_checkpoint_recovery_required");
    if(run.status==="failed")await checkpointRecovery.reopenCheckpoint(root,node,current);
    await entry.startSeriesChild(root.task_id,node.plan,node.id,current,true);
   }));
   if (withSeriesEpisodeIteration && node.pipeline_id === "short-drama") {
    if ("kind" in root.request || root.request.pipeline_id !== "series-production") throw Error("series_child_original_root");
    const {series_id}=seriesProductionInputSchema.parse(root.request.input);
    await withSeriesEpisodeIteration(root.task_session_id,series_id,node.id,signal,reopen);
   } else {
    await reopen(signal);
   }
  }else await entry.startSeriesChild(root.task_id,node.plan,node.id,signal);
  return this.lookup(root,node,derived,signal);
 }
 async cancel(root:CreationAdmissionV2,node:SeriesRunNodeV1,signal:AbortSignal){await this.options.authorizeRoot(root,signal,"cancel");const original=await this.options.entry().originalAdmission(node.task_id);if(original){await this.options.authority.resolve(original,signal);await this.options.entry().cancel(node.task_id);}}
}

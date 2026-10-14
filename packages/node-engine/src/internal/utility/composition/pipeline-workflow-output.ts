import {canonicalCreationValue,pipelineWorkflowCollectionSchema,pipelineObservedProviderSchema,pipelineObservedProviderTerminalSchema,type PipelineProducedInputEvidence,type CapabilitySelection} from "@onepix/application";
import {artifactRecordSchema,historyJsonValueSchema,type ArtifactRef,type RelativeArtifactPath} from "@onepix/domain";
import {normalizedProbeSchema,type NormalizedProbe} from "@onepix/media";
import {workflowDescriptorSchema,type ProviderRegistryLease,type WorkflowSubmitRequest} from "@onepix/model-ports";
import {standardCapabilityDescriptorSchema,type StandardCapabilityDescriptor} from "@onepix/pipelines";
import {FilePipelineSourceStore} from "@onepix/persistence";
import {compositionDigest as hash,verifiedCompositionBytes} from "../media/creation-composition-authority.js";
import {readCreationWorkflowSubmission} from "../task-session/creation-provider-accounting.js";
import {executeWorkflowCollection} from "./pipeline-workflow-collection-execution.js";
import type {readProducedInputAuthority} from "./pipeline-produced-input-authority.js";
import type {DesktopPipelineRunCompositionPortOptions} from "./full-pipeline-port.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
export type WorkflowPublished={artifact:ArtifactRef;path:RelativeArtifactPath;size:number;probe?:NormalizedProbe;generation_proof?:PipelineProducedInputEvidence["proof"]};
export type WorkflowDescriptor=Extract<StandardCapabilityDescriptor,{execution:"workflow"}>;
export type ObserveCollection=(externalRef:string,collect:()=>Promise<WorkflowPublished>)=>Promise<WorkflowPublished>;
export type PerformWorkflow=(request:WorkflowSubmitRequest,descriptor:WorkflowDescriptor,observe:ObserveCollection)=>Promise<WorkflowPublished>;
type Scope=Awaited<ReturnType<typeof readProducedInputAuthority>>;
export function retainedWorkflowDescriptor(lease:ProviderRegistryLease,selection:CapabilitySelection,role:"speech"|"animation"):WorkflowDescriptor{
 const rows=lease.workflow_catalog.filter(row=>row.profile_id===selection.profile_id&&row.workflow.workflow_id===selection.workflow_id&&row.workflow.model_id===selection.model_id&&row.workflow.provider_id===selection.provider_id),row=rows[0];
 if(rows.length!==1||!row)throw Error("pipeline_workflow_registration_missing");const workflow=workflowDescriptorSchema.parse(row.workflow),reference_inputs=lease.workflowReferenceInputs?.(selection);
 if(!workflow.capabilities.includes(role==="speech"?"speech":"video")||!reference_inputs||reference_inputs.workflow_digest!==workflow.digest)throw Error("pipeline_workflow_registration_mismatch");
 const speech_configuration=role==="speech"?lease.speechConfiguration?.(selection):undefined;
 return standardCapabilityDescriptorSchema.parse({adapter:workflow.adapter,execution:"workflow",reference_inputs,media_kind:role==="speech"?"audio":"video",registry_identity:workflow.workflow_id,runninghub_eligible:workflow.adapter.id==="runninghub",selection,supports_cancel:workflow.supports_cancel,...(speech_configuration?{speech_configuration}:{})}) as WorkflowDescriptor;
}
/** Called with target/body already authenticated by the original speech/animation producer owner. */
export async function produceWorkflowOutput(input:{options:DesktopPipelineRunCompositionPortOptions;lease:ProviderRegistryLease;scope:Scope;frame:number;part:number;role:"speech"|"animation";request:WorkflowSubmitRequest;descriptor:WorkflowDescriptor;admit:()=>Promise<Scope>;perform:PerformWorkflow},signal:AbortSignal){
 const {scope,options,request,descriptor,frame,part,role}=input,store=new FilePipelineSourceStore(options.root),shot=scope.plan.document.shots[frame]!;
 const admit=async()=>{signal.throwIfAborted();const current=await input.admit();if(!same(retainedWorkflowDescriptor(input.lease,request.selection,role),descriptor))throw Error("pipeline_workflow_descriptor_changed");return current;};
 const original={run:scope.owner.run,request:scope.owner.request,request_digest:scope.owner.request_digest,checkpoint:scope.checkpoint,checkpoint_digest:hash(scope.checkpoint),plan:scope.plan,plan_digest:hash(scope.plan),storyboard_owner:{id:scope.owner.id,digest:hash(scope.owner)},shot_id:shot.id,frame_index:frame,part_index:part,role,provider_request:request,provider_request_digest:hash(request)};
 if(scope.run.origin?.kind==="creation"){
  const id=`collection_${hash([scope.owner.run,scope.owner.request_digest,shot.id,role,part])}`,known=await store.workflowCollection(id);
  const execute=async(externalRef:string,collect:()=>Promise<WorkflowPublished>)=>{
   const ownerFor=async()=>{const current=await admit();if(!current.creationOwner||!current.creation)throw Error("pipeline_workflow_creation_owner_missing");const submit=await readCreationWorkflowSubmission({parent:current.creationOwner.parent,state:current.creation.state,request,external_task_ref:externalRef,adapter:descriptor.adapter,resources:options.resources},signal);return pipelineWorkflowCollectionSchema.parse({schema_version:1,id,...original,workflow_key:role==="speech"?`frame.${frame}.speech.${part}`:`frame.${frame}.animation`,descriptor,descriptor_digest:hash(descriptor),submit});};
   const owner=await ownerFor();return executeWorkflowCollection({owner,store,artifacts:options.artifacts,assertCurrent:async()=>{if(!same(await ownerFor(),owner))throw Error("pipeline_workflow_original_changed");},collect},signal);
  };
  if(known)return execute(known.submit.external_task_ref,async()=>{throw Error("pipeline_workflow_known_dispatch_forbidden");});
  const current=await input.admit(),operation=current.creation?.state.operations.find(row=>row.id===current.creationOwner?.parent.operation_id),callId=`provider_${hash({task_id:request.task_id,capability:"workflow",correlation_id:request.correlation_id}).slice(0,48)}`;
  if(!operation||operation.provider_calls?.some(call=>call.id===callId))throw Error("pipeline_workflow_original_submit_unavailable");
  await admit();const result=await input.perform(request,descriptor,execute);await admit();
  const saved=await store.workflowCollection(id),terminal=await store.workflowCollectionTerminal(id);
  if(!saved||!terminal||!same(result.generation_proof,{kind:"workflow-collection",id,terminal_digest:hash(terminal)})||!same(result.artifact,terminal.artifact))throw Error("pipeline_workflow_collection_result_missing");
  return {...result,probe:normalizedProbeSchema.parse(result.probe),generation_proof:{kind:"workflow-collection" as const,id,terminal_digest:hash(terminal)}};
 }
 // Standalone provenance wraps the existing original submit + collection once; no independent spend owner.
 const owner=pipelineObservedProviderSchema.parse({schema_version:1,id:`observed_${hash([scope.owner.run,scope.owner.request_digest,shot.id,role,part])}`,...original,provider_snapshot:input.lease.snapshot,provider_snapshot_digest:hash(input.lease.snapshot),selection:request.selection});
 await admit();const reserved=await store.reserveObservedProvider(owner);let terminal;
 if(!reserved.created){terminal=await store.observedProviderTerminal(owner.id);if(!terminal)throw Error("pipeline_workflow_original_unknown");if(terminal.owner_digest!==hash(owner)||terminal.provider_output_digest!==hash(terminal.provider_output))throw Error("pipeline_workflow_terminal_mismatch");await verifiedCompositionBytes(options.artifacts,terminal.artifact,terminal.record,signal);await admit();}
 else{
  let external_task_ref:string|undefined;await admit();const result=await input.perform(request,descriptor,async(ref,collect)=>{if(external_task_ref)throw Error("pipeline_workflow_duplicate_collect");external_task_ref=ref;await admit();return collect();});await admit();
  if(!external_task_ref||result.artifact.task_id!==owner.run.task_id||result.artifact.kind!==(role==="speech"?"audio":"video"))throw Error("pipeline_workflow_actual_output_mismatch");
  const records=(await options.artifacts.list(owner.run.task_id)).map(row=>artifactRecordSchema.parse(row)).filter(row=>row.path===result.path&&row.kind===result.artifact.kind&&row.sha256===result.artifact.digest&&row.size===result.size&&row.task_id===owner.run.task_id);if(records.length!==1)throw Error("pipeline_workflow_actual_record_mismatch");const record=records[0]!;await verifiedCompositionBytes(options.artifacts,result.artifact,record,signal);
  const provider_output=historyJsonValueSchema.parse({external_task_ref,result});terminal=pipelineObservedProviderTerminalSchema.parse({schema_version:1,id:owner.id,owner_digest:hash(owner),artifact:result.artifact,record,probe:normalizedProbeSchema.parse(result.probe),provider_output,provider_output_digest:hash(provider_output)});await admit();terminal=await store.publishObservedProvider(terminal);
 }
 return {artifact:terminal.artifact,path:terminal.record.path,size:terminal.record.size,probe:normalizedProbeSchema.parse(terminal.probe),generation_proof:{kind:"provider-observation" as const,id:owner.id,terminal_digest:hash(terminal)}};
}

/** Read-only exact collection provenance for subsequent source/native inputs. */
export async function readWorkflowCollectionOutput(options:DesktopPipelineRunCompositionPortOptions,scope:Scope,evidence:PipelineProducedInputEvidence,target:{frame:number;part:number;role:"speech"|"animation"},signal:AbortSignal){
 const proof=evidence.proof;if(proof.kind!=="workflow-collection"||!scope.creationOwner||!scope.creation)throw Error("pipeline_workflow_collection_original_missing");
 const store=new FilePipelineSourceStore(options.root),owner=await store.workflowCollection(proof.id),terminal=await store.workflowCollectionTerminal(proof.id);
 if(!owner||!terminal||terminal.owner_digest!==hash(owner)||hash(terminal)!==proof.terminal_digest||!same(terminal.artifact,evidence.artifact)||!same(owner.run,scope.owner.run)||!same(owner.request,scope.owner.request)||!same(owner.checkpoint,scope.checkpoint)||!same(owner.plan,scope.plan)||owner.storyboard_owner.id!==scope.owner.id||owner.storyboard_owner.digest!==hash(scope.owner)||owner.frame_index!==target.frame||owner.part_index!==target.part||owner.role!==target.role)throw Error("pipeline_workflow_collection_binding_mismatch");
 const descriptor=standardCapabilityDescriptorSchema.parse(owner.descriptor),request=owner.provider_request;
 if(descriptor.execution!=="workflow"||descriptor.media_kind!==(target.role==="speech"?"audio":"video")||!request||typeof request!=="object"||Array.isArray(request)||request.correlation_id!==(target.role==="speech"?`correlation_${target.frame.toString(36).padStart(12,"0")}${target.part.toString(36).padStart(12,"0")}sp`:`correlation_${target.frame.toString(36).padStart(24,"0")}av`))throw Error("pipeline_workflow_collection_request_mismatch");
 const actual=await readCreationWorkflowSubmission({parent:scope.creationOwner.parent,state:scope.creation.state,request,adapter:descriptor.adapter,external_task_ref:owner.submit.external_task_ref,resources:options.resources},signal);
 if(!same(actual,owner.submit))throw Error("pipeline_workflow_collection_submit_changed");
 await verifiedCompositionBytes(options.artifacts,evidence.artifact,terminal.record,signal);signal.throwIfAborted();return {owner,terminal};
}

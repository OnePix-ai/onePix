import {canonicalCreationValue,pipelineCreationProviderPublicationSchema,type PipelineProducedInputEvidence} from "@onepix/application";
import type {ArtifactRecord} from "@onepix/domain";
import {FilePipelineSourceStore} from "@onepix/persistence";
import {compositionDigest as hash,verifiedCompositionBytes} from "../media/creation-composition-authority.js";
import {readCreationProducedProviderResult} from "../task-session/creation-provider-accounting.js";
import type {readProducedInputAuthority} from "./pipeline-produced-input-authority.js";
import type {DesktopPipelineRunCompositionPortOptions} from "./full-pipeline-port.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
type Scope=Awaited<ReturnType<typeof readProducedInputAuthority>>;
export interface CreationProviderTarget {frame:number;part:number;role:"speech"|"animation";}
const identity=(scope:Scope,callId:string)=>`publication_${hash([scope.owner.run,scope.owner.request_digest,callId])}`;
/** Actual path/bytes are observed locally; they are never added to the original provider reply. */
export async function publishCreationProviderPublication(options:DesktopPipelineRunCompositionPortOptions,scope:Scope,evidence:PipelineProducedInputEvidence,record:ArtifactRecord,probe:unknown,target:CreationProviderTarget,signal:AbortSignal){
 if(evidence.proof.kind!=="provider-result"||!scope.creationOwner)throw Error("pipeline_creation_publication_original_missing");
 const value=pipelineCreationProviderPublicationSchema.parse({schema_version:1,id:identity(scope,evidence.proof.call_id),run:scope.owner.run,request:scope.owner.request,request_digest:scope.owner.request_digest,checkpoint:scope.checkpoint,checkpoint_digest:hash(scope.checkpoint),plan:scope.plan,plan_digest:hash(scope.plan),storyboard_owner:{id:scope.owner.id,digest:hash(scope.owner)},admission_digest:hash(scope.creationOwner.parent),shot_id:scope.plan.document.shots[target.frame]!.id,frame_index:target.frame,part_index:target.part,role:target.role,evidence,record,probe});
 await verifiedCompositionBytes(options.artifacts,evidence.artifact,record,signal);signal.throwIfAborted();
 await new FilePipelineSourceStore(options.root).publishCreationProvider(value);
 return readCreationProviderPublication(options,scope,evidence,target,signal);
}
export async function readCreationProviderPublication(options:DesktopPipelineRunCompositionPortOptions,scope:Scope,evidence:PipelineProducedInputEvidence,target:CreationProviderTarget,signal:AbortSignal){
 const proof=evidence.proof;
 if(proof.kind!=="provider-result"||!scope.creationOwner||!scope.creation)throw Error("pipeline_creation_publication_original_missing");
 const value=await new FilePipelineSourceStore(options.root).creationProviderPublication(identity(scope,proof.call_id));
 if(!value)throw Error("pipeline_creation_publication_unavailable");
 if(!same(value.evidence,evidence)||!same(value.run,scope.owner.run)||!same(value.request,scope.owner.request)||!same(value.checkpoint,scope.checkpoint)||!same(value.plan,scope.plan)||value.storyboard_owner.id!==scope.owner.id||value.storyboard_owner.digest!==hash(scope.owner)||value.admission_digest!==hash(scope.creationOwner.parent)||value.frame_index!==target.frame||value.part_index!==target.part||value.role!==target.role)throw Error("pipeline_creation_publication_binding_mismatch");
 const actual=await readCreationProducedProviderResult({parent:scope.creationOwner.parent,state:scope.creation.state,request:proof.request,capability:target.role==="speech"?"speech":"video",artifact:evidence.artifact,resources:options.resources},signal);
 if(!same(actual,proof))throw Error("pipeline_creation_publication_provider_mismatch");
 await verifiedCompositionBytes(options.artifacts,evidence.artifact,value.record,signal);return value;
}
export async function findCreationProviderPublication(options:DesktopPipelineRunCompositionPortOptions,scope:Scope,request:{task_id:string;correlation_id:string},target:CreationProviderTarget,signal:AbortSignal){
 const callId=`provider_${hash({task_id:request.task_id,capability:target.role==="speech"?"speech":"video",correlation_id:request.correlation_id}).slice(0,48)}`;
 const value=await new FilePipelineSourceStore(options.root).creationProviderPublication(identity(scope,callId));
 if(!value){
  const prior=scope.creation?.state.operations.find(operation=>operation.id===scope.creationOwner?.parent.operation_id)?.provider_calls?.some(call=>call.id===callId);
  if(prior)throw Error("pipeline_creation_publication_unavailable");
  return undefined;
 }
 if(value.evidence.proof.kind!=="provider-result"||!same(value.evidence.proof.request,request))throw Error("pipeline_creation_publication_request_changed");
 return readCreationProviderPublication(options,scope,value.evidence,target,signal);
}

import {readWorkflowCollectionOutput} from "./pipeline-workflow-output.js";
import {readCreationProviderPublication} from "./pipeline-creation-provider-publication.js";
import {extname} from "node:path";
import {z} from "zod";
import {assetBasedInputSchema,canonicalCreationValue,pipelineProducedSourceSelectionSchema,pipelineSourceMaterializationSchema,resolveAssetShotStrategy,type PipelineProducedInputEvidence} from "@onepix/application";
import {artifactRefSchema,relativeArtifactPathSchema,historyJsonValueSchema} from "@onepix/domain";
import {normalizedProbeSchema} from "@onepix/media";
import {FilePipelineSourceStore} from "@onepix/persistence";
import {compositionDigest as hash,verifiedCompositionBytes} from "../media/creation-composition-authority.js";
import {readCreationProducedProviderResult} from "../task-session/creation-provider-accounting.js";
import {readProducedInputAuthority} from "./pipeline-produced-input-authority.js";
import {copyContinuityResource,verifyContinuityResource} from "./continuity-resource.js";
import type {DesktopPipelineRunCompositionPortOptions} from "./full-pipeline-port.js";
import type {DesktopPipelineSourceOwner} from "./pipeline-source-owner.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
type Selection=z.infer<typeof pipelineProducedSourceSelectionSchema>;
/** Internal current-production copy. It consumes committed provenance; it never invokes a producer. */
export async function materializeProducedSource(options:DesktopPipelineRunCompositionPortOptions,raw:Selection,verifyReceipt:DesktopPipelineSourceOwner["verifyReceipt"],signal:AbortSignal,readOnly=false){
 const selection=pipelineProducedSourceSelectionSchema.parse(raw),store=new FilePipelineSourceStore(options.root),scope=await readProducedInputAuthority(options,selection.artifact.task_id,undefined,signal),target=selection.target;
 const input=assetBasedInputSchema.parse(scope.owner.request.input),scenes=z.array(z.object({asset:z.object({kind:z.enum(["image","video"]),resource:z.unknown()}).passthrough(),narrations:z.array(z.string())}).passthrough()).parse(scope.checkpoint.context.scenes),scene=scenes[target.frame_index];
 if(!scene||scope.plan.document.shots[target.frame_index]?.id!==target.shot_id||selection.artifact.kind!==(target.input_role==="first_frame"?"image":"audio"))throw Error("pipeline_produced_source_target_mismatch");
 const strategy=resolveAssetShotStrategy(scene.asset as Parameters<typeof resolveAssetShotStrategy>[0],input.authoring?.shots?.[target.frame_index],input.animation);
 if(strategy.kind!=="animate"||target.input_role==="driving_audio"&&strategy.parameters.use_narration_audio_as_driving_audio!==true)throw Error("pipeline_produced_source_strategy_mismatch");
 const admit=async()=>{const current=await readProducedInputAuthority(options,selection.artifact.task_id,undefined,signal);if(!same(current.owner,scope.owner)||!same(current.plan,scope.plan)||!same(current.checkpoint,scope.checkpoint))throw Error("pipeline_produced_source_phase_changed");return current;};
 const readEvidence=async(evidence:PipelineProducedInputEvidence,expected:{frame:number;role:"speech"|"animation"|"source";part:number})=>{
  const proof=evidence.proof;let record:import("@onepix/domain").ArtifactRecord,probe:unknown=null;
  if(proof.kind==="provider-observation"){
   const owner=await store.observedProvider(proof.id),terminal=await store.observedProviderTerminal(proof.id);
   if(!owner||!terminal||hash(terminal)!==proof.terminal_digest||terminal.owner_digest!==hash(owner)||!same(terminal.artifact,evidence.artifact)||!same(owner.run,scope.owner.run)||!same(owner.request,scope.owner.request)||!same(owner.checkpoint,scope.checkpoint)||!same(owner.plan,scope.plan)||owner.storyboard_owner.id!==scope.owner.id||owner.storyboard_owner.digest!==hash(scope.owner)||owner.frame_index!==expected.frame||owner.part_index!==expected.part||owner.role!==expected.role||!owner.provider_snapshot||typeof owner.provider_snapshot!=="object"||Array.isArray(owner.provider_snapshot)||owner.provider_snapshot.snapshot_id!==scope.owner.snapshots.provider.id)throw Error("pipeline_produced_source_provider_mismatch");
   record=terminal.record;probe=terminal.probe;
  }else if(proof.kind==="workflow-collection"){
   if(expected.role==="source")throw Error("pipeline_workflow_collection_target_mismatch");
   const saved=await readWorkflowCollectionOutput(options,await admit(),evidence,{frame:expected.frame,part:expected.part,role:expected.role},signal);record=saved.terminal.record;probe=saved.terminal.probe;
  }else if(proof.kind==="provider-result"){
   const current=await admit();if(!current.creationOwner||!current.creation||expected.role==="source")throw Error("pipeline_produced_source_provider_owner_missing");
   const actual=await readCreationProducedProviderResult({parent:current.creationOwner.parent,state:current.creation.state,request:proof.request,capability:expected.role==="speech"?"speech":"video",artifact:evidence.artifact,resources:options.resources},signal);
   const request=z.object({correlation_id:z.string()}).passthrough().parse(proof.request),correlation=expected.role==="speech"?`correlation_${expected.frame.toString(36).padStart(12,"0")}${expected.part.toString(36).padStart(12,"0")}sp`:`correlation_${expected.frame.toString(36).padStart(24,"0")}av`;
   if(!same(actual,proof)||request.correlation_id!==correlation)throw Error("pipeline_produced_source_provider_request_mismatch");
   const publication=await readCreationProviderPublication(options,current,evidence,{frame:expected.frame,part:expected.part,role:expected.role},signal);record=publication.record;probe=publication.probe;
  }else if(proof.kind==="source-publication"){
   const source=await verifyReceipt(proof.receipt,signal),publication=await store.publication(source.id),original=scenes[expected.frame];
   if(expected.role!=="source"||!publication||source.id!==proof.owner_id||hash(source)!==proof.owner_digest||!same(source.run,scope.owner.run)||source.request_digest!==scope.owner.request_digest||!same(publication.artifact,evidence.artifact)||source.selection.kind!=="task-resource"||!same(source.selection.ref,original?.asset.resource))throw Error("pipeline_produced_source_original_mismatch");record=publication.record;probe=publication.probe;
  }else throw Error("pipeline_produced_source_nested_terminal_invalid");
  const bytes=await verifiedCompositionBytes(options.artifacts,evidence.artifact,record,signal);return {record,bytes,probe};
 };
 let original:Awaited<ReturnType<typeof readEvidence>>;
 if(selection.proof.kind==="native-terminal"){
  const proof=selection.proof,owner=await store.native(proof.id),terminal=await store.nativeTerminal(proof.id),concat=target.input_role==="driving_audio",frame=concat?target.frame_index:target.frame_index-1;
  if(!owner||!terminal||terminal.owner_digest!==hash(owner)||hash(terminal)!==proof.terminal_digest||!same(terminal.artifact,selection.artifact)||!same(owner.run,scope.owner.run)||!same(owner.request,scope.owner.request)||!same(owner.checkpoint,scope.checkpoint)||!same(owner.plan,scope.plan)||owner.storyboard_owner.id!==scope.owner.id||owner.storyboard_owner.digest!==hash(scope.owner)||owner.frame_index!==frame||owner.role!==(concat?"narration_concat":"previous_tail")||!concat&&(strategy.reference!=="previous_tail"||frame<0))throw Error("pipeline_produced_source_native_mismatch");
  for(const [part,evidence] of owner.inputs.entries())await readEvidence(evidence,{frame,part,role:concat?"speech":evidence.proof.kind==="source-publication"?"source":"animation"});
  original={record:terminal.record,probe:terminal.probe,bytes:await verifiedCompositionBytes(options.artifacts,terminal.artifact,terminal.record,signal)};
 }else{
  if(target.input_role==="first_frame"&&strategy.reference==="previous_tail"&&target.frame_index>0)throw Error("pipeline_produced_source_original_tail_required");
  if(target.input_role==="driving_audio"&&(scope.plan.document.shots[target.frame_index]?.narration?.parts??scene.narrations).length!==1)throw Error("pipeline_produced_source_original_concat_required");
  original=await readEvidence({artifact:selection.artifact,proof:selection.proof},{frame:target.frame_index,role:target.input_role==="first_frame"?"source":"speech",part:0});
 }
 await admit();const id=`source_${hash([scope.owner.run,scope.owner.request_digest,selection])}`,extension=extname(original.record.path).slice(1).toLowerCase(),artifact=artifactRefSchema.parse({...selection.artifact,id:`art_${hash(id).slice(0,26)}`}),path=relativeArtifactPathSchema.parse(`assets/${artifact.id}.${extension}`);
 const owner=pipelineSourceMaterializationSchema.parse({schema_version:1,id,phase:"production",run:scope.owner.run,request:scope.owner.request,request_digest:scope.owner.request_digest,checkpoint:scope.checkpoint,checkpoint_digest:hash(scope.checkpoint),production_plan:scope.plan,workspace:scope.owner.workspace,workspace_root_digest:scope.owner.workspace_root_digest,selection,source:{...selection,record:original.record},intended:{artifact,path},...(scope.creationOwner?{creation_proof:{operation_id:scope.creationOwner.parent.operation_id,admission_digest:hash(scope.creationOwner.parent)}}:{})});
 const previous=await store.get(id),publication=await store.publication(id);
 if(previous&&!same(previous,owner))throw Error("pipeline_produced_source_owner_changed");
 if(publication){
  if(!previous||publication.owner_digest!==hash(owner)||!publication.generation_resource)throw Error("pipeline_produced_source_publication_mismatch");
  await verifiedCompositionBytes(options.artifacts,artifact,publication.record,signal);await verifyContinuityResource(options.resources,artifact,publication.generation_resource,signal);await admit();
  return {artifact,path:publication.record.path,size:publication.record.size,source_receipt:publication.source_receipt,generation_resource:publication.generation_resource,probe:publication.probe===null?null:normalizedProbeSchema.parse(publication.probe)};
 }
 if(readOnly||previous)throw Error("pipeline_produced_source_original_unknown");
 const reserved=await store.admit(owner);if(!reserved.created)throw Error("pipeline_produced_source_original_unknown");await admit();
 const record=await options.artifacts.put({task_id:artifact.task_id,kind:artifact.kind,path,bytes:original.bytes});await verifiedCompositionBytes(options.artifacts,artifact,record,signal);
 const generation_resource=await copyContinuityResource(options.resources,artifact,original.bytes,extension,async()=>{await admit();},signal);await admit();
 const source_receipt=await options.resources.putJson(artifact.task_id,{schema_version:1,kind:"pipeline-source",id,owner_digest:hash(owner)},signal),probe=original.probe===null?null:normalizedProbeSchema.parse(original.probe);
 await admit();await store.publish({schema_version:1,id,owner_digest:hash(owner),artifact,record,source_receipt,generation_resource,probe:probe===null?null:historyJsonValueSchema.parse(probe)});
 return {artifact,path:record.path,size:record.size,source_receipt,generation_resource,probe};
}

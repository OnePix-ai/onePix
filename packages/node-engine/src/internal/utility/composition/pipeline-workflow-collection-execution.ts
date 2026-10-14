import {canonicalCreationValue,pipelineWorkflowCollectionSchema,pipelineWorkflowCollectionTerminalSchema,pipelineProducedInputEvidenceSchema,type ArtifactStore,type PipelineWorkflowCollection} from "@onepix/application";
import {artifactRecordSchema,artifactRefSchema,type ArtifactRef,type RelativeArtifactPath} from "@onepix/domain";
import {normalizedProbeSchema,type NormalizedProbe} from "@onepix/media";
import type {FilePipelineSourceStore} from "@onepix/persistence";
import {compositionDigest as hash,verifiedCompositionBytes} from "../media/creation-composition-authority.js";
interface Published {artifact:ArtifactRef;path:RelativeArtifactPath;size:number;probe?:NormalizedProbe;}
interface CollectionExecution {
 owner:PipelineWorkflowCollection;store:Pick<FilePipelineSourceStore,"reserveWorkflowCollection"|"workflowCollectionTerminal"|"publishWorkflowCollection">;artifacts:ArtifactStore;
 /** Re-read original succeeded submit, retained descriptor and live source/phase authority. */
 assertCurrent:()=>Promise<void>;
 /** Existing collect/materializer only. Never calls submit or reconstructs a lost adapter map. */
 collect:()=>Promise<Published>;
}
export async function executeWorkflowCollection(options:CollectionExecution,signal:AbortSignal){
 const owner=pipelineWorkflowCollectionSchema.parse(options.owner),admit=async()=>{signal.throwIfAborted();await options.assertCurrent();signal.throwIfAborted();};
 await admit();const reserved=await options.store.reserveWorkflowCollection(owner);
 if(canonicalCreationValue(reserved.owner)!==canonicalCreationValue(owner))throw Error("pipeline_workflow_collection_owner_changed");
 let terminal;
 if(!reserved.created){
  const raw=await options.store.workflowCollectionTerminal(owner.id);if(!raw)throw Error("pipeline_workflow_collection_original_unknown");terminal=pipelineWorkflowCollectionTerminalSchema.parse(raw);
  if(terminal.owner_digest!==hash(owner)||terminal.artifact.task_id!==owner.run.task_id||terminal.artifact.kind!==(owner.role==="speech"?"audio":"video"))throw Error("pipeline_workflow_collection_terminal_mismatch");
  await admit();await verifiedCompositionBytes(options.artifacts,terminal.artifact,terminal.record,signal);await admit();
 }else{
  await admit();const result=await options.collect();await admit();
  const artifact=artifactRefSchema.parse(result.artifact);if(artifact.task_id!==owner.run.task_id||artifact.kind!==(owner.role==="speech"?"audio":"video"))throw Error("pipeline_workflow_collection_output_mismatch");
  const records=(await options.artifacts.list(owner.run.task_id)).map(value=>artifactRecordSchema.parse(value)).filter(record=>record.path===result.path&&record.task_id===artifact.task_id&&record.kind===artifact.kind&&record.sha256===artifact.digest&&record.size===result.size);
  if(records.length!==1)throw Error("pipeline_workflow_collection_record_mismatch");const record=records[0]!;await verifiedCompositionBytes(options.artifacts,artifact,record,signal);
  terminal=pipelineWorkflowCollectionTerminalSchema.parse({schema_version:1,id:owner.id,owner_digest:hash(owner),artifact,record,probe:normalizedProbeSchema.parse(result.probe)});await admit();terminal=await options.store.publishWorkflowCollection(terminal);
 }
 const evidence=pipelineProducedInputEvidenceSchema.parse({artifact:terminal.artifact,proof:{kind:"workflow-collection",id:owner.id,terminal_digest:hash(terminal)}});
 return {artifact:evidence.artifact,path:terminal.record.path,size:terminal.record.size,probe:normalizedProbeSchema.parse(terminal.probe),generation_proof:evidence.proof};
}

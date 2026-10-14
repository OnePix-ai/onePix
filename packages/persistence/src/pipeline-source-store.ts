import {pipelineWorkflowCollectionSchema,pipelineWorkflowCollectionTerminalSchema,type PipelineWorkflowCollection,type PipelineWorkflowCollectionTerminal} from "@onepix/application";
import {pipelineCreationProviderPublicationSchema,type PipelineCreationProviderPublication} from "@onepix/application";
import {pipelineObservedProviderSchema,pipelineObservedProviderTerminalSchema,type PipelineObservedProvider,type PipelineObservedProviderTerminal} from "@onepix/application";
import {pipelineNativeSourceSchema,pipelineNativeSourceTerminalSchema,type PipelineNativeSource,type PipelineNativeSourceTerminal} from "@onepix/application";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { z } from "zod";
import { pipelineSourceMaterializationSchema, pipelineSourcePublicationSchema, type PipelineSourceMaterialization, type PipelineSourcePublication } from "@onepix/application";
import { getExistingAgentRecordNamespaceReference, canonicalAgentJson, readAgentRecord, recordFileName, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
const namespace = "pipeline-source-materializations-v1";
const idSchema = z.string().min(1).max(256);
const digest = (value: unknown) => createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
function validate(raw: unknown) {
  const owner = pipelineSourceMaterializationSchema.parse(raw);
  if (digest(owner.request) !== owner.request_digest || digest(owner.checkpoint) !== owner.checkpoint_digest || owner.checkpoint.original_request && digest(owner.checkpoint.original_request) !== owner.request_digest) throw Error("pipeline_source_original_digest_mismatch");
  return owner;
}
function validateNative(raw:unknown){
 const value=pipelineNativeSourceSchema.parse(raw);
 if(digest(value.request)!==value.request_digest||digest(value.checkpoint)!==value.checkpoint_digest||digest(value.plan)!==value.plan_digest||digest(value.job)!==value.job_digest||value.plan.work.digest!==digest(value.plan.document))throw Error("pipeline_native_source_digest_mismatch");
 for(const input of value.inputs)if(input.proof.kind==="provider-result"&&digest(input.proof.request)!==input.proof.request_digest)throw Error("pipeline_native_source_provider_digest_mismatch");
 return value;
}
function validateObserved(raw:unknown){
 const value=pipelineObservedProviderSchema.parse(raw);
 if(value.id!==`observed_${digest([value.run,value.request_digest,value.shot_id,value.role,value.part_index])}`)throw Error("pipeline_observed_provider_identity_mismatch");
 if(digest(value.request)!==value.request_digest||digest(value.checkpoint)!==value.checkpoint_digest||digest(value.plan)!==value.plan_digest||digest(value.provider_request)!==value.provider_request_digest||digest(value.provider_snapshot)!==value.provider_snapshot_digest||value.plan.work.digest!==digest(value.plan.document))throw Error("pipeline_observed_provider_digest_mismatch");
 return value;
}
function validateCreationPublication(raw:unknown){
 const value=pipelineCreationProviderPublicationSchema.parse(raw),proof=value.evidence.proof;
 if(proof.kind!=="provider-result"||value.id!==`publication_${digest([value.run,value.request_digest,proof.call_id])}`||digest(value.request)!==value.request_digest||digest(value.checkpoint)!==value.checkpoint_digest||digest(value.plan)!==value.plan_digest||digest(proof.request)!==proof.request_digest||value.plan.work.digest!==digest(value.plan.document))throw Error("pipeline_creation_publication_identity_mismatch");
 return value;
}
function validateCollection(raw:unknown){
 const value=pipelineWorkflowCollectionSchema.parse(raw);
 if(value.id!==`collection_${digest([value.run,value.request_digest,value.shot_id,value.role,value.part_index])}`||digest(value.request)!==value.request_digest||digest(value.checkpoint)!==value.checkpoint_digest||digest(value.plan)!==value.plan_digest||digest(value.provider_request)!==value.provider_request_digest||digest(value.descriptor)!==value.descriptor_digest||value.plan.work.digest!==digest(value.plan.document))throw Error("pipeline_workflow_collection_identity_mismatch");
 return value;
}
export class FilePipelineSourceStore {
  readonly root: string;
  constructor(root: string) { this.root = root; }
  async #read<T>(raw: string, parse: (value: unknown) => T, key: (value: T) => string) {
    const id = idSchema.parse(raw), directory = await getExistingAgentRecordNamespaceReference(this.root, namespace), name = recordFileName(id);
    if (directory === undefined) return undefined;
    if ((await readdir(directory.path)).some(entry => entry.startsWith(`${name}.`) && entry.endsWith(".bad"))) throw Error("pipeline_source_record_quarantined");
    return readAgentRecord(this.root, namespace, id, parse, key, directory.identity);
  }
  workflowCollection(id:string){return this.#read(`collection:${id}`,validateCollection,value=>`collection:${value.id}`);}
  workflowCollectionTerminal(id:string){return this.#read(`collection-terminal:${id}`,value=>pipelineWorkflowCollectionTerminalSchema.parse(value),value=>`collection-terminal:${value.id}`);}
  async reserveWorkflowCollection(raw:PipelineWorkflowCollection){
    const value=validateCollection(raw),key=`collection:${value.id}`;
    return withAgentRecordLease(this.root,namespace,key,async()=>{
      const previous=await this.workflowCollection(value.id);
      if(previous&&canonicalAgentJson(previous)!==canonicalAgentJson(value))throw Error("pipeline_workflow_collection_conflict");
      if(!previous)await writeAgentRecord(this.root,namespace,key,value);
      return {owner:previous??value,created:!previous};
    });
  }
  async publishWorkflowCollection(raw:PipelineWorkflowCollectionTerminal){
    const value=pipelineWorkflowCollectionTerminalSchema.parse(raw),key=`collection-terminal:${value.id}`;
    return withAgentRecordLease(this.root,namespace,key,async()=>{
      const owner=await this.workflowCollection(value.id);
      if(!owner||value.owner_digest!==digest(owner)||value.artifact.task_id!==owner.run.task_id||value.artifact.kind!==(owner.role==="speech"?"audio":"video")||value.record.task_id!==owner.run.task_id||value.record.kind!==value.artifact.kind||value.record.sha256!==value.artifact.digest)throw Error("pipeline_workflow_collection_terminal_mismatch");
      const previous=await this.workflowCollectionTerminal(value.id);
      if(previous&&canonicalAgentJson(previous)!==canonicalAgentJson(value))throw Error("pipeline_workflow_collection_terminal_conflict");
      if(!previous)await writeAgentRecord(this.root,namespace,key,value);
      return previous??value;
    });
  }
  creationProviderPublication(id:string){return this.#read(`creation-publication:${id}`,validateCreationPublication,value=>`creation-publication:${value.id}`);}
  async publishCreationProvider(raw:PipelineCreationProviderPublication){
    const value=validateCreationPublication(raw),key=`creation-publication:${value.id}`;
    return withAgentRecordLease(this.root,namespace,key,async()=>{
      const previous=await this.creationProviderPublication(value.id);
      if(previous&&canonicalAgentJson(previous)!==canonicalAgentJson(value))throw Error("pipeline_creation_publication_conflict");
      if(!previous)await writeAgentRecord(this.root,namespace,key,value);
      return previous??value;
    });
  }
  observedProvider(id:string){return this.#read(`observed:${id}`,validateObserved,value=>`observed:${value.id}`);}
  observedProviderTerminal(id:string){return this.#read(`observed-terminal:${id}`,value=>pipelineObservedProviderTerminalSchema.parse(value),value=>`observed-terminal:${value.id}`);}
  async reserveObservedProvider(raw:PipelineObservedProvider){
    const value=validateObserved(raw),key=`observed:${value.id}`;
    return withAgentRecordLease(this.root,namespace,key,async()=>{
      const previous=await this.observedProvider(value.id);
      if(previous&&canonicalAgentJson(previous)!==canonicalAgentJson(value))throw Error("pipeline_observed_provider_conflict");
      if(!previous)await writeAgentRecord(this.root,namespace,key,value);
      return {owner:previous??value,created:!previous};
    });
  }
  async publishObservedProvider(raw:PipelineObservedProviderTerminal){
    const value=pipelineObservedProviderTerminalSchema.parse(raw),key=`observed-terminal:${value.id}`;
    return withAgentRecordLease(this.root,namespace,key,async()=>{
      const owner=await this.observedProvider(value.id);
      if(!owner||digest(owner)!==value.owner_digest||value.artifact.task_id!==owner.run.task_id||value.artifact.kind!==(owner.role==="speech"?"audio":"video")||value.record.task_id!==owner.run.task_id||value.record.kind!==value.artifact.kind||value.record.sha256!==value.artifact.digest||digest(value.provider_output)!==value.provider_output_digest)throw Error("pipeline_observed_provider_terminal_binding_mismatch");
      const previous=await this.observedProviderTerminal(value.id);
      if(previous&&canonicalAgentJson(previous)!==canonicalAgentJson(value))throw Error("pipeline_observed_provider_terminal_conflict");
      if(!previous)await writeAgentRecord(this.root,namespace,key,value);
      return previous??value;
    });
  }
  native(id:string){return this.#read(`native:${id}`,validateNative,value=>`native:${value.id}`);}
  nativeTerminal(id:string){return this.#read(`native-terminal:${id}`,value=>pipelineNativeSourceTerminalSchema.parse(value),value=>`native-terminal:${value.id}`);}
  async reserveNative(raw:PipelineNativeSource){
    const value=validateNative(raw),key=`native:${value.id}`;
    return withAgentRecordLease(this.root,namespace,key,async()=>{
      const previous=await this.native(value.id);
      if(previous&&canonicalAgentJson(previous)!==canonicalAgentJson(value))throw Error("pipeline_native_source_conflict");
      if(!previous)await writeAgentRecord(this.root,namespace,key,value);
      return {owner:previous??value,created:!previous};
    });
  }
  async publishNative(raw:PipelineNativeSourceTerminal){
    const value=pipelineNativeSourceTerminalSchema.parse(raw),key=`native-terminal:${value.id}`;
    return withAgentRecordLease(this.root,namespace,key,async()=>{
      const owner=await this.native(value.id),{digest:artifactDigest,...output}=value.artifact;
      if(!owner||digest(owner)!==value.owner_digest||canonicalAgentJson(owner.job.output)!==canonicalAgentJson(output)||value.record.task_id!==owner.run.task_id||value.record.kind!==value.artifact.kind||value.record.sha256!==artifactDigest||value.record.path!==`media/${value.artifact.id}.${value.artifact.kind==="image"?"png":"mp3"}`)throw Error("pipeline_native_source_terminal_binding_mismatch");
      const previous=await this.nativeTerminal(value.id);
      if(previous&&canonicalAgentJson(previous)!==canonicalAgentJson(value))throw Error("pipeline_native_source_terminal_conflict");
      if(!previous)await writeAgentRecord(this.root,namespace,key,value);
      return previous??value;
    });
  }
  get(id: string) { return this.#read(id, validate, value => value.id); }
  async admit(raw: PipelineSourceMaterialization) {
    const value = validate(raw);
    return withAgentRecordLease(this.root, namespace, value.id, async () => {
      const previous = await this.get(value.id);
      if (previous && canonicalAgentJson(previous) !== canonicalAgentJson(value)) throw Error("pipeline_source_owner_conflict");
      if (!previous) await writeAgentRecord(this.root, namespace, value.id, value);
      return { owner: previous ?? value, created: !previous };
    });
  }
  publication(id: string) { return this.#read(`${id}:publication`, value => pipelineSourcePublicationSchema.parse(value), value => `${value.id}:publication`); }
  async publish(raw: PipelineSourcePublication) {
    const value = pipelineSourcePublicationSchema.parse(raw), key = `${value.id}:publication`;
    return withAgentRecordLease(this.root, namespace, key, async () => {
      const owner = await this.get(value.id);
      if (!owner || digest(owner) !== value.owner_digest || canonicalAgentJson(owner.intended.artifact) !== canonicalAgentJson(value.artifact) || owner.intended.path !== value.record.path || value.record.sha256 !== value.artifact.digest || value.record.task_id !== owner.run.task_id || value.record.kind !== value.artifact.kind || value.source_receipt.task_id !== owner.run.task_id) throw Error("pipeline_source_publication_binding_mismatch");
      const continuity=owner.selection.kind==="current-produced"||owner.selection.kind==="creation-artifact"&&owner.selection.target.role==="continuity";
      if(continuity!==Boolean(value.generation_resource)||value.generation_resource&&(value.generation_resource.task_id!==owner.run.task_id||value.generation_resource.digest!==value.artifact.digest))throw Error("pipeline_source_generation_binding_mismatch");
      const previous = await this.publication(value.id);
      if (previous && canonicalAgentJson(previous) !== canonicalAgentJson(value)) throw Error("pipeline_source_publication_conflict");
      if (!previous) await writeAgentRecord(this.root, namespace, key, value);
      return previous ?? value;
    });
  }
}

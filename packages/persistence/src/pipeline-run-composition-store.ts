import {pipelineRunProductionRecordSchema,type PipelineRunProductionRecord,standaloneProductionAllowanceIdentity,productionPhaseResultSchema,productionPhasePolicySchema,productionPhaseTargets} from "@onepix/application";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { z } from "zod";
import { pipelineRunCompositionPublicationSchema, type PipelineRunCompositionPublication, pipelineRunCompositionRecordSchema, type PipelineRunCompositionRecord, type PipelineRunCompositionStore } from "@onepix/application";
import { getExistingAgentRecordNamespaceReference, canonicalAgentJson, readAgentRecord, recordFileName, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
const namespace = "pipeline-run-compositions-v1";
const idSchema = z.string().min(1).max(256);
const digest = (value: unknown) => createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
function validate(raw: unknown): PipelineRunCompositionRecord {
  const value = pipelineRunCompositionRecordSchema.parse(raw);
  if (digest(value.request) !== value.request_digest || digest(value.checkpoint) !== value.checkpoint_digest || digest(value.document) !== value.document_digest) throw Error("pipeline_composition_original_digest_mismatch");
  return value;
}
/** Guarded, immutable run ownership survives active checkpoint cleanup. */
export class FilePipelineRunCompositionStore implements PipelineRunCompositionStore {
  readonly root: string;
  constructor(root: string) { this.root = root; }
  async get(rawId: string) {
    const id = idSchema.parse(rawId), directory = await getExistingAgentRecordNamespaceReference(this.root, namespace), name = recordFileName(id);
    if (directory === undefined) return undefined;
    if ((await readdir(directory.path)).some(entry => entry.startsWith(`${name}.`) && entry.endsWith(".bad"))) throw Error("pipeline_composition_owner_quarantined");
    return readAgentRecord(this.root, namespace, id, validate, value => value.id, directory.identity);
  }
  getPublication(id: string) {
    return readAgentRecord(this.root, namespace, `publication:${idSchema.parse(id)}`, value => pipelineRunCompositionPublicationSchema.parse(value), value => `publication:${value.id}`);
  }
  async complete(raw: PipelineRunCompositionPublication) {
    const value = pipelineRunCompositionPublicationSchema.parse(raw), owner = await this.get(value.id);
    if (value.local_repair&&owner?.phase.kind!=="final")throw Error("pipeline_local_repair_final_owner_required");
    if (!owner || digest(owner) !== value.owner_digest || value.receipt_ref.task_id !== owner.run.task_id) throw Error("pipeline_composition_publication_owner_mismatch");
    await withAgentRecordLease(this.root, namespace, `publication:${value.id}`, async () => {
      const previous = await this.getPublication(value.id);
      if (previous) { if (canonicalAgentJson(previous) !== canonicalAgentJson(value)) throw Error("pipeline_composition_publication_conflict"); return; }
      await writeAgentRecord(this.root, namespace, `publication:${value.id}`, value);
    });
  }
  private async validateProduction(raw:unknown){
    const value=pipelineRunProductionRecordSchema.parse(raw),owner=await this.get(value.owner_id);
    if(!owner||owner.phase.kind!=="storyboard"||digest(owner)!==value.owner_digest)throw Error("pipeline_production_owner_mismatch");
    if(digest(value.checkpoint)!==value.checkpoint_digest||digest(value.plan)!==value.plan_digest)throw Error("pipeline_production_digest_mismatch");
    const same=(a:unknown,b:unknown)=>canonicalAgentJson(a)===canonicalAgentJson(b),plan=value.plan,checkpoint=value.checkpoint;
    if(owner.run.origin.kind==="creation"){
      const seal=value.creation_seal,phase=seal?.phase,proof=phase?.proof;
      if(!seal||!phase||!proof||proof.pipeline_operation_id!==owner.run.origin.operation_id||proof.task_id!==owner.run.task_id||proof.phase_id!==owner.phase.phase_id||proof.owner_id!==owner.id||proof.owner_digest!==digest(owner)||proof.request_digest!==owner.request_digest||proof.checkpoint_digest!==value.checkpoint_digest||proof.prepared_document_digest!==owner.document_digest||proof.prepared_document_revision!==owner.document.revision||!same(phase.checkpoint,checkpoint)||!same(phase.production,plan)||plan.parent_allowance_digest!==digest(seal.allowance)||!same(plan.feedback_event_ids,(phase.derivations??[]).map(row=>row.proof.feedback_event_id))||plan.work.id!==owner.document.id||plan.work.revision!==phase.review.document_revision||plan.work.digest!==digest(plan.document)||!same(plan.effective.context,owner.checkpoint.context)||!same(checkpoint.original_request,owner.request))throw Error("pipeline_production_creation_binding_mismatch");
      const preparation=productionPhaseResultSchema.parse(checkpoint.context.production_preparation);
      if(!same(preparation.draft,owner.document)||preparation.phase_id!==owner.phase.phase_id||plan.prepared_document_digest!==owner.document_digest)throw Error("pipeline_production_creation_binding_mismatch");
      return value;
    }
    if(value.creation_seal)throw Error("pipeline_production_creation_binding_mismatch");
    const preparation=productionPhaseResultSchema.parse(checkpoint.context.production_preparation),policy=productionPhasePolicySchema.parse(owner.request.input.production_phase);
    const seal={schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:owner.request_digest,policy_digest:digest(policy),draft_digest:owner.document_digest,targets:productionPhaseTargets(owner.document)};
    if(!same(checkpoint.original_request,owner.request)||!same(checkpoint.context.input,owner.request.input)||checkpoint.task_id!==owner.run.task_id||checkpoint.pipeline_id!==owner.run.pipeline_id||preparation.phase_id!==owner.phase.phase_id||preparation.request_digest!==owner.request_digest||!same(preparation.draft,owner.document)||plan.phase_id!==owner.phase.phase_id||plan.request_digest!==owner.request_digest||plan.prepared_document_digest!==owner.document_digest||!same(plan.document,owner.document)||plan.work.digest!==owner.document_digest||plan.work.revision!==owner.document.revision||plan.work.id!==owner.document.id||plan.feedback_event_ids.length||plan.source_overrides.length||!same(plan.effective.context,owner.checkpoint.context)||plan.policy_digest!==digest(policy)||plan.target_seal_digest!==digest(seal)||plan.parent_allowance_digest!==digest(standaloneProductionAllowanceIdentity(owner)))throw Error("pipeline_production_original_binding_mismatch");
    return value;
  }
  async getProduction(rawId:string):Promise<PipelineRunProductionRecord|undefined>{
    const id=idSchema.parse(rawId),key=`production:${id}`,directory=await getExistingAgentRecordNamespaceReference(this.root,namespace),name=recordFileName(key);
    if(directory===undefined)return undefined;
    const assertNotQuarantined=async()=>{if((await readdir(directory.path)).some(entry=>entry.startsWith(`${name}.`)&&entry.endsWith(".bad")))throw Error("pipeline_production_child_quarantined");};
    await assertNotQuarantined();const value=await readAgentRecord(this.root,namespace,key,raw=>pipelineRunProductionRecordSchema.parse(raw),record=>`production:${record.owner_id}`,directory.identity);await assertNotQuarantined();
    return value?this.validateProduction(value):undefined;
  }
  async sealProduction(raw:PipelineRunProductionRecord):Promise<PipelineRunProductionRecord>{
    const value=await this.validateProduction(raw),key=`production:${value.owner_id}`;
    return withAgentRecordLease(this.root,namespace,key,async()=>{
      const previous=await this.getProduction(value.owner_id);
      if(previous){if(canonicalAgentJson(previous)!==canonicalAgentJson(value))throw Error("pipeline_production_original_conflict");return previous;}
      await writeAgentRecord(this.root,namespace,key,value,undefined,{createOnly:true});return value;
    });
  }
  async admit(raw: PipelineRunCompositionRecord) {
    const value = validate(raw);
    return withAgentRecordLease(this.root, namespace, value.id, async () => {
      const previous = await this.get(value.id);
      if (previous) {
        if (canonicalAgentJson(previous) !== canonicalAgentJson(value)) throw Error("pipeline_composition_owner_conflict");
        return previous;
      }
      await writeAgentRecord(this.root, namespace, value.id, value);
      return value;
    });
  }
}

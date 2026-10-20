import {canonicalCreationValue,productionPhasePolicySchema,productionPhaseResultSchema,productionPhaseTargetSealSchema,productionPhaseTargets,type CreationStateV2} from "@onepix/application";
import type {FilePipelineRunCompositionStore,TaskResourceStore} from "@onepix/persistence";
import type {CreationResourceExecution} from "../task-session/creation-runner-factory.js";
import type {DesktopCreationCompositionAuthority} from "../media/creation-composition-authority.js";
import {compositionDigest as digest} from "../media/creation-composition-authority.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Read the immutable original phase authorization; neither current targets nor new action names expand it. */
export class DesktopCreationRepairScope {
 constructor(readonly options:{owners:Pick<FilePipelineRunCompositionStore,"get">;resources:Pick<TaskResourceStore,"resolve">;authority:Pick<DesktopCreationCompositionAuthority,"resolveProducerOwner">}){}
 async resolve(owned:CreationResourceExecution,state:CreationStateV2,signal:AbortSignal){
  signal.throwIfAborted();await owned.revalidate();
  const phase=state.production_phase,checkpoint=phase?.checkpoint,operation=state.operations.find(row=>row.id===phase?.proof.pipeline_operation_id);
  if(!phase||!checkpoint||!operation||operation.status!=="succeeded"||operation.cancel_requested_at||state.session.task_session_id!==owned.task_session_id||state.document.id!==owned.original.document.id)throw Error("repair_original_phase_missing");
  const {parent,run}=await this.options.authority.resolveProducerOwner(phase.proof.pipeline_operation_id,signal,true),owner=await this.options.owners.get(phase.proof.owner_id);
  const allowance=parent.parent_allowance?.owner_id??parent.identity_digest;
  const ownedParent=owned.source==="intent"&&"original_owner" in owned.original?owned.original.original_owner.identity_digest:"parent_allowance" in owned.original?owned.original.parent_allowance?.owner_id??owned.original.identity_digest:owned.original.identity_digest;
  if(!state.parent_allowance||state.parent_allowance.owner_id!==allowance||ownedParent!==allowance||operation.authorization.parent_allowance?.owner_id!==allowance)throw Error("repair_same_parent_required");
  if(run.status!=="completed"||parent.task_session_id!==state.session.task_session_id||parent.document.id!==state.document.id||parent.document.revision!==phase.proof.original_document_revision||!owner||owner.phase.kind!=="storyboard"||owner.id!==phase.proof.owner_id||digest(owner)!==phase.proof.owner_digest||owner.document_digest!==digest(owner.document)||owner.document_digest!==phase.proof.prepared_document_digest||owner.document.revision!==phase.proof.prepared_document_revision||owner.run.task_id!==parent.task_id||owner.phase.phase_id!==phase.proof.phase_id||owner.snapshots.creation?.admission_digest!==digest(parent)||!same(owner.request,parent.request)||owner.request_digest!==phase.proof.request_digest||digest(checkpoint)!==phase.proof.checkpoint_digest||checkpoint.task_id!==parent.task_id||checkpoint.request_sha256!==owner.request_digest||!same(checkpoint.original_request,owner.request)||checkpoint.completed_stage!=="prepare_production"||checkpoint.next_stage!=="produce_assets")throw Error("repair_original_phase_mismatch");
  const policy=productionPhasePolicySchema.parse(owner.request.input.production_phase),target_seal=productionPhaseTargetSealSchema.parse({schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:owner.request_digest,policy_digest:digest(policy),draft_digest:owner.document_digest,targets:productionPhaseTargets(owner.document)});
  const prepared=productionPhaseResultSchema.parse(checkpoint.context.production_preparation);
  if(prepared.phase_id!==phase.proof.phase_id||prepared.request_digest!==owner.request_digest||!same(prepared.draft,owner.document)||prepared.assessment_ref.task_id!==parent.task_id)throw Error("repair_original_assessment_mismatch");
  const assessment=JSON.parse(new TextDecoder().decode((await this.options.resources.resolve(prepared.assessment_ref,signal)).bytes));
  if(assessment.kind!=="production-phase-assessment"||assessment.phase_id!==prepared.phase_id||assessment.owner_id!==owner.id||assessment.owner_digest!==digest(owner)||!same(assessment.target_seal,target_seal))throw Error("repair_original_assessment_mismatch");
  signal.throwIfAborted();await owned.revalidate();
  return {policy_digest:digest(policy),parent_allowance_id:allowance,max_automatic_attempts:policy.automatic_repair.max_attempts_per_input as 0|1,remedies:policy.automatic_repair.remedies,targets:target_seal.targets};
 }
}

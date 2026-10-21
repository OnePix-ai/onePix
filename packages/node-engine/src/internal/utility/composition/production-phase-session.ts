import {readProductionCanonicalDraft} from "./production-canonical-draft.js";
import { requireVideoCreationDocument } from "@onepix/domain";
import {verifyProductionResourceBindings} from "./production-resource-bindings.js";
import {CreationProductionPhaseReviewService,canonicalCreationValue,productionPhasePolicySchema,productionPhaseTargets,productionPhaseTargetSealSchema,pipelineRunCompositionIdentitySchema,buildProductionPlan,standaloneProductionAllowanceIdentity,type CreationSessionStore,type ProductionPhaseResult,type CreationProductionPhaseAuthority} from "@onepix/application";
import type {PipelineCheckpointV1} from "@onepix/domain";
import {FilePipelineRunCompositionStore} from "@onepix/persistence";
import {compositionDigest} from "../media/creation-composition-authority.js";
import type {DesktopProductionPhaseOptions} from "./production-phase.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
export type DesktopProductionPhaseSessionOptions=DesktopProductionPhaseOptions&{publishQuality?:(taskSessionId:import("@onepix/domain").TaskSessionId,ownerId:string,signal:AbortSignal)=>Promise<unknown>;sessions:CreationSessionStore;clock:{now():Date};verifyDerivation?:CreationProductionPhaseAuthority["verifyDerivation"]};
/** Read original preparation, bytes, policy and actual proxy; no producer or renderer effect. */
export async function openDesktopProductionPhase(options:DesktopProductionPhaseSessionOptions,checkpoint:PipelineCheckpointV1,result:ProductionPhaseResult,signal:AbortSignal){
 const run=await options.tasks.loadRun(checkpoint.task_id);
 if(!run||!["running","awaiting_review"].includes(run.status))throw Error("production_phase_review_run_missing");
 const original=run.origin?.kind==="creation"?await options.creationAuthority?.resolveProducerOwner(run.origin.operation_id,signal):undefined;
 if(run.origin?.kind==="creation"&&!original)throw Error("production_phase_review_admission_missing");
 const identity=pipelineRunCompositionIdentitySchema.parse({task_id:run.task_id,created_at:run.created_at,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,provider_invocation_scope:run.provider_invocation_scope,origin:run.origin});
 const store=new FilePipelineRunCompositionStore(options.root),owner=await store.get(`pipeline_${compositionDigest(identity)}_storyboard`);
 if(!owner||owner.phase.kind!=="storyboard"||!same(owner.document,result.draft)||owner.phase.phase_id!==result.phase_id)throw Error("production_phase_review_owner_missing");
 const policy=productionPhasePolicySchema.parse(owner.request.input.production_phase),target_seal=productionPhaseTargetSealSchema.parse({schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:owner.request_digest,policy_digest:compositionDigest(policy),draft_digest:owner.document_digest,targets:productionPhaseTargets(owner.document)});
 const canonical=await readProductionCanonicalDraft(owner,options.dramaPreparation,signal);
 const verify=async(active:AbortSignal)=>{
  const saved=await options.checkpoints.load(run.task_id),retained=await store.get(owner.id),current=await options.tasks.loadRun(run.task_id);
  if(!saved||!same(saved,checkpoint)||checkpoint.completed_stage!=="prepare_production"||checkpoint.next_stage!=="produce_assets"||!same(checkpoint.context.production_preparation,result)||!current||!["running","awaiting_review"].includes(current.status)||!same({...current,status:run.status,review:undefined},{...run,review:undefined})||!retained||!same(retained,owner)||owner.request_digest!==checkpoint.request_sha256||!same(owner.request,checkpoint.original_request))throw Error("production_phase_review_exact_proof_mismatch");
  if(original){const admission=await options.creationAuthority?.resolveProducerOwner(original.parent.operation_id,active);if(!admission||!same(admission.parent,original.parent)||!same(owner.request,original.parent.request)||owner.snapshots.creation?.admission_digest!==compositionDigest(original.parent))throw Error("production_phase_review_exact_proof_mismatch");}
  const draft=JSON.parse(new TextDecoder().decode((await options.resources.resolve(result.draft_ref,active)).bytes));if(!same(draft,owner.document))throw Error("production_phase_review_draft_resource_mismatch");
  const assessment=JSON.parse(new TextDecoder().decode((await options.resources.resolve(result.assessment_ref,active)).bytes));
  if(assessment.kind!=="production-phase-assessment"||assessment.phase_id!==result.phase_id||assessment.owner_id!==owner.id||assessment.owner_digest!==compositionDigest(owner)||!same(assessment.target_seal,target_seal))throw Error("production_phase_review_assessment_mismatch");
  if(result.status==="ready"){const published=await options.composition.readStoryboardPublication(owner.id,active);if(result.owner_id!==owner.id||!same(published.artifact,result.proxy)||!same(published.receipt_ref,result.receipt_ref))throw Error("production_phase_review_proxy_mismatch");}
 };
 await verify(signal);
 const planFor=(current:typeof owner.document,parent_allowance_digest:string,feedback_event_ids:string[])=>buildProductionPlan({phase_id:result.phase_id,request_digest:checkpoint.request_sha256,checkpoint_digest:compositionDigest(checkpoint),canonical,prepared:owner.document,current,policy,target_seal,parent_allowance_digest,feedback_event_ids},compositionDigest);
 if(!original)return {owner,store,verify,planFor,creation:undefined};
 const proof={schema_version:1 as const,pipeline_operation_id:original.parent.operation_id,task_id:run.task_id,phase_id:result.phase_id,request_digest:checkpoint.request_sha256,checkpoint_digest:compositionDigest(checkpoint),original_document_revision:original.parent.document.revision,prepared_document_revision:owner.document.revision,prepared_document_digest:owner.document_digest,owner_id:owner.id,owner_digest:compositionDigest(owner)};
 const service=new CreationProductionPhaseReviewService({sessions:options.sessions,clock:options.clock,digest:compositionDigest,authority:{verify:async(current,state,active)=>{
  await verify(active);
  if(!same(current,proof)||state.session.task_session_id!==original.parent.task_session_id||state.session.scope!==original.parent.scope||state.session.project_id!==original.parent.project_id||state.production_phase&&!same(state.production_phase.checkpoint,checkpoint))throw Error("production_phase_review_exact_proof_mismatch");
 },...(options.verifyDerivation?{verifyDerivation:options.verifyDerivation}:{}),verifyPlan:async(plan,state,active)=>{
  await verifyProductionResourceBindings(owner,requireVideoCreationDocument(original.parent.document),options.stylePreparation?.verifyChoice?(style,active)=>options.stylePreparation!.verifyChoice!(owner.run,owner.request,style,active):undefined,active);
  await verify(active);const operation=state.operations.find(value=>value.id===original.parent.operation_id),expected=planFor(requireVideoCreationDocument(state.document),compositionDigest(state.parent_allowance??operation?.authorization.parent_allowance??operation?.authorization),(state.production_phase?.derivations??[]).map(row=>row.proof.feedback_event_id));
  if(!same(plan,expected))throw Error("production_phase_sealed_plan_mismatch");
 }}});
 return {owner,store,verify,planFor,creation:{original,proof,service}};
}
/** Re-entry reconciles the current authenticated phase publication, never retargets its initial report. */
export async function publishCurrentProductionQuality(options:Pick<DesktopProductionPhaseSessionOptions,"sessions"|"publishQuality">,owner:import("@onepix/application").PipelineRunCompositionRecord,taskSessionId:import("@onepix/domain").TaskSessionId,signal:AbortSignal){
 if(!options.publishQuality)return;
 const state=await options.sessions.get(taskSessionId),phase=state?.production_phase;
 if(!state||state.session.task_session_id!==taskSessionId||!phase||phase.proof.owner_id!==owner.id||phase.proof.owner_digest!==compositionDigest(owner))throw Error("production_quality_original_owner_mismatch");
 const latest=phase.derivations?.at(-1);
 if(latest){
  const receipt=state.receipts.find(row=>row.operation_id===latest.proof.operation_id);
  if(!receipt||receipt.revision!==latest.receipt_revision||receipt.document_revision!==state.document.revision||latest.proof.to.revision!==state.document.revision||latest.proof.to.digest!==compositionDigest(state.document)||!same(latest.preview,phase.preview)||!same(latest.review,phase.review))throw Error("production_quality_current_work_mismatch");
  // The callback re-reads the immutable owner, original journal/receipt and actual native publication.
  await options.publishQuality(taskSessionId,latest.proof.owner.id,signal);
 }else{
  if(!same(state.document,owner.document))throw Error("production_quality_current_work_mismatch");
  await options.publishQuality(taskSessionId,owner.id,signal);
 }
}
/** Checkpoint re-entry authenticates the same original; production is sealed before provider dispatch. */
export function createDesktopProductionPhaseReview(options:DesktopProductionPhaseSessionOptions){
 const review=async(checkpoint:PipelineCheckpointV1,result:ProductionPhaseResult,signal:AbortSignal)=>{
  const binding=await openDesktopProductionPhase(options,checkpoint,result,signal);if(!binding.creation)return undefined;
  const {creation,owner}=binding,state=await options.sessions.get(creation.original.parent.task_session_id);if(!state)throw Error("production_phase_review_session_missing");
  const disposition=await creation.service.publish({stage:owner.run.pipeline_id==="short-drama"?"storyboard":"rough_cut",task_session_id:state.session.task_session_id,expected_revision:state.revision,phase:creation.proof,checkpoint,document:owner.document,artifacts:owner.document.shots.flatMap(shot=>shot.selected_visual?[shot.selected_visual]:[]),...(result.status==="ready"?{preview:result.proxy}:{}),summary:result.status==="ready"?`Storyboard preview is ready.${result.missing_audio?` ${result.missing_audio}.`:""} Vision and transcription are not covered by local assessment.`:result.reason},signal);
  if(result.status==="ready")await publishCurrentProductionQuality(options,owner,state.session.task_session_id,signal);
  return disposition;
 };
 return Object.assign(review,{resolveProduction:async(checkpoint:PipelineCheckpointV1,result:ProductionPhaseResult,signal:AbortSignal)=>{
  const binding=await openDesktopProductionPhase(options,checkpoint,result,signal),{creation,owner}=binding;
  if(creation){
   const state=await options.sessions.get(creation.original.parent.task_session_id);if(!state)throw Error("production_plan_session_missing");
   const operation=state.operations.find(value=>value.id===creation.proof.pipeline_operation_id),plan=state.production_phase?.production??binding.planFor(requireVideoCreationDocument(state.document),compositionDigest(state.parent_allowance??operation?.authorization.parent_allowance??operation?.authorization),(state.production_phase?.derivations??[]).map(row=>row.proof.feedback_event_id));
   const sealed=await creation.service.sealProduction({task_session_id:state.session.task_session_id,expected_revision:state.revision,plan},signal),current=await options.sessions.get(state.session.task_session_id);
   if(!current?.production_phase?.production||!same(current.production_phase.production,sealed))throw Error("production_plan_creation_seal_missing");
   await binding.verify(signal);await binding.store.sealProduction({schema_version:1,owner_id:owner.id,owner_digest:compositionDigest(owner),checkpoint,checkpoint_digest:compositionDigest(checkpoint),plan:sealed,plan_digest:compositionDigest(sealed),creation_seal:{phase:current.production_phase,allowance:JSON.parse(canonicalCreationValue(current.parent_allowance??operation?.authorization.parent_allowance??operation?.authorization))}});
   return sealed;
  }
  const plan=binding.planFor(owner.document,compositionDigest(standaloneProductionAllowanceIdentity(owner)),[]),record={schema_version:1 as const,owner_id:owner.id,owner_digest:compositionDigest(owner),checkpoint,checkpoint_digest:compositionDigest(checkpoint),plan,plan_digest:compositionDigest(plan)};
  await binding.verify(signal);signal.throwIfAborted();return (await binding.store.sealProduction(record)).plan;
 }});
}

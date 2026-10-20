import { productionPlanSchema, type ProductionPlan } from "./production-plan.js";
import { z } from "zod";
import { pipelineCheckpointSchema, artifactRefSchema, canAdvanceCreationStage, creationArtifactRevisionRefSchema, videoCreationDocumentSchema, pipelineReviewSchema, sha256Schema, taskIdSchema, taskSessionIdSchema, type PipelineReviewV1 } from "@onepix/domain";
import { canonicalCreationValue, creationStateSchema, CreationSessionError, type CreationSessionStore, type CreationStateV2 } from "./contracts.js";
import { assertCreationProposal } from "./session-service.js";
const id=z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/u),revision=z.number().int().nonnegative();
export const creationProductionPhaseProofSchema=z.object({schema_version:z.literal(1),pipeline_operation_id:id,task_id:taskIdSchema,phase_id:id,request_digest:sha256Schema,checkpoint_digest:sha256Schema,original_document_revision:revision,prepared_document_revision:revision,prepared_document_digest:sha256Schema,owner_id:id,owner_digest:sha256Schema}).strict();
const review=z.object({id,stage:z.enum(["storyboard","rough_cut"]),document_revision:revision,artifacts:z.array(creationArtifactRevisionRefSchema),summary:z.string().max(32768)}).strict();
export const creationProductionPhaseDerivationSchema=z.object({schema_version:z.literal(1),operation_id:id,feedback_event_id:z.string().min(1).max(128),binding_digest:sha256Schema,from:z.object({revision,digest:sha256Schema}).strict(),to:z.object({revision,digest:sha256Schema}).strict(),owner:z.object({id,digest:sha256Schema}).strict()}).strict();
const derivedPublicationSchema=z.object({proof:creationProductionPhaseDerivationSchema,review,publication_digest:sha256Schema,receipt_revision:revision,preview:artifactRefSchema.optional()}).strict();
export const creationProductionPhasePublicationSchema=z.object({proof:creationProductionPhaseProofSchema,publication_digest:sha256Schema,checkpoint:pipelineCheckpointSchema.optional(),review,preview:artifactRefSchema.optional(),derivations:z.array(derivedPublicationSchema).max(64).optional(),production:z.lazy(()=>productionPlanSchema).optional()}).strict().superRefine((value,ctx)=>{
 let previous={revision:value.proof.prepared_document_revision,digest:value.proof.prepared_document_digest};const operations=new Set<string>(),feedback=new Set<string>();
 for(const row of value.derivations??[]){if(row.proof.from.revision!==previous.revision||row.proof.from.digest!==previous.digest||row.proof.to.revision!==previous.revision+1||row.review.document_revision!==row.proof.to.revision||operations.has(row.proof.operation_id)||feedback.has(row.proof.feedback_event_id))ctx.addIssue({code:"custom",message:"production_phase_derivation_chain_invalid"});previous=row.proof.to;operations.add(row.proof.operation_id);feedback.add(row.proof.feedback_event_id);}
 if(value.review.document_revision!==previous.revision)ctx.addIssue({code:"custom",message:"production_phase_current_review_mismatch"});
});
export type CreationProductionPhaseDerivation=z.infer<typeof creationProductionPhaseDerivationSchema>;
const publishSchema=z.object({stage:z.enum(["storyboard","rough_cut"]).optional(),task_session_id:taskSessionIdSchema,expected_revision:revision,phase:creationProductionPhaseProofSchema,document:videoCreationDocumentSchema,summary:review.shape.summary,artifacts:review.shape.artifacts,checkpoint:pipelineCheckpointSchema.optional(),preview:artifactRefSchema.optional()}).strict();
export type CreationProductionPhaseProof=z.infer<typeof creationProductionPhaseProofSchema>;
export interface CreationProductionPhaseAuthority {
 verify(proof:CreationProductionPhaseProof,state:CreationStateV2,signal:AbortSignal):Promise<void>;
 verifyDerivation?(proof:CreationProductionPhaseDerivation,state:CreationStateV2,signal:AbortSignal):Promise<void>;
 verifyPlan?(plan:ProductionPlan,state:CreationStateV2,signal:AbortSignal):Promise<void>;
}
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Host-authenticated phase adoption; never an extra operation or spending owner. */
type CreationProductionPhaseReviewOptions={sessions:CreationSessionStore;clock:{now():Date};digest:(value:unknown)=>string;authority:CreationProductionPhaseAuthority};
export class CreationProductionPhaseReviewService {
 readonly options:CreationProductionPhaseReviewOptions;
 constructor(options:CreationProductionPhaseReviewOptions){this.options=options;}
 private original(state:CreationStateV2,phase:CreationProductionPhaseProof){
  const operation=state.operations.find(value=>value.id===phase.pipeline_operation_id);
  if(!operation||!["dispatched","running"].includes(operation.status)||operation.cancel_requested_at||!operation.dispatched_at||operation.document_revision!==phase.original_document_revision||operation.input_digest!==phase.request_digest||state.operations.some(value=>value.id!==operation.id&&["prepared","dispatched","running","unknown"].includes(value.status)))throw Error("production_phase_original_operation_mismatch");
 }
 async publish(raw:z.infer<typeof publishSchema>,signal:AbortSignal){
  const input=publishSchema.parse(raw),state=await this.options.sessions.get(input.task_session_id);
  if(!state)throw new CreationSessionError("NOT_FOUND");
  this.original(state,input.phase);await this.options.authority.verify(input.phase,state,signal);
  if(input.checkpoint&&(input.checkpoint.completed_stage!=="prepare_production"||input.checkpoint.next_stage!=="produce_assets"||input.checkpoint.task_id!==input.phase.task_id||input.checkpoint.request_sha256!==input.phase.request_digest||this.options.digest(input.checkpoint)!==input.phase.checkpoint_digest))throw Error("production_phase_retained_checkpoint_mismatch");
  if(input.stage==="storyboard"&&state.operations.find(row=>row.id===input.phase.pipeline_operation_id)?.capability!=="short-drama")throw Error("production_phase_stage_not_admitted");
  const publication_digest=this.options.digest({...(input.stage==="storyboard"?{stage:input.stage}:{}),phase:input.phase,document:input.document,summary:input.summary,artifacts:input.artifacts,...(input.checkpoint?{checkpoint:input.checkpoint}:{}),...(input.preview?{preview:input.preview}:{})});
  if(state.production_phase){if(!same(state.production_phase.proof,input.phase)||state.production_phase.publication_digest!==publication_digest)throw Error("production_phase_publication_conflict");return this.disposition({task_session_id:input.task_session_id,phase:input.phase},signal);}
  if(state.revision!==input.expected_revision||state.document.revision!==input.phase.original_document_revision)throw new CreationSessionError("REVISION_CONFLICT");
  if(input.document.revision!==input.phase.prepared_document_revision||this.options.digest(input.document)!==input.phase.prepared_document_digest||input.artifacts.some(ref=>!input.document.artifacts.some(artifact=>same(ref,{id:artifact.id,revision:artifact.revision}))))throw Error("production_phase_document_mismatch");
  assertCreationProposal(state.document,input.document);
  const review={id:input.phase.phase_id,stage:input.stage??"rough_cut" as const,document_revision:input.document.revision,artifacts:input.artifacts,summary:input.summary};
  state.undo_stack.push(state.document.revision);state.redo_stack=[];state.document=input.document;
  state.production_phase={proof:input.phase,publication_digest,review,...(input.checkpoint?{checkpoint:input.checkpoint}:{}),...(input.preview?{preview:input.preview}:{})};
  const auto=canAdvanceCreationStage(state.session.execution_policy,review.stage,state.document.revision);
  state.session.current_stage=review.stage;delete state.pipeline_stage_review;state.session.phase=auto?"working":"awaiting_review";
  if(auto)delete state.session.pending_review;else state.session.pending_review=review;
  state.revision++;state.session.updated_at=this.options.clock.now().toISOString();
  signal.throwIfAborted();await this.options.authority.verify(input.phase,state,signal);
  if(!await this.options.sessions.save(creationStateSchema.parse(state),input.expected_revision))throw new CreationSessionError("REVISION_CONFLICT");
  return this.disposition({task_session_id:input.task_session_id,phase:input.phase},signal);
 }
 /** Only the host-authenticated nested local application may publish a derived current review. */
 async derive(raw:z.infer<typeof publishSchema>&{derivation:CreationProductionPhaseDerivation},signal:AbortSignal){
  const input=publishSchema.extend({derivation:creationProductionPhaseDerivationSchema}).parse(raw),state=await this.options.sessions.get(input.task_session_id),phase=state?.production_phase;
  if(!state||!phase||!same(input.phase,phase.proof))throw Error("production_phase_derivation_original_missing");
  this.original(state,phase.proof);await this.options.authority.verify(phase.proof,state,signal);
  if(!this.options.authority.verifyDerivation)throw Error("production_phase_derivation_authority_missing");
  const identity=this.options.digest({derivation:input.derivation,document:input.document,summary:input.summary,artifacts:input.artifacts,preview:input.preview??null});
  const previous=phase.derivations?.find(row=>row.proof.operation_id===input.derivation.operation_id);
  if(previous){if(previous.publication_digest!==identity)throw Error("production_phase_derivation_conflict");await this.options.authority.verifyDerivation(previous.proof,state,signal);return state.receipts.find(receipt=>receipt.operation_id===input.derivation.operation_id)!;}
  if(phase.production)throw Error("production_phase_production_already_sealed");
  if(state.revision!==input.expected_revision)throw new CreationSessionError("REVISION_CONFLICT");
  if(state.session.phase!=="awaiting_review"||!same(state.session.pending_review,phase.review)||input.derivation.from.revision!==state.document.revision||input.derivation.from.digest!==this.options.digest(state.document)||input.derivation.to.revision!==input.document.revision||input.derivation.to.digest!==this.options.digest(input.document)||input.document.revision!==state.document.revision+1||state.receipts.some(receipt=>receipt.operation_id===input.derivation.operation_id)||input.artifacts.some(ref=>!input.document.artifacts.some(artifact=>same(ref,{id:artifact.id,revision:artifact.revision}))))throw Error("production_phase_derivation_current_mismatch");
  assertCreationProposal(state.document,input.document);
  await this.options.authority.verifyDerivation(input.derivation,state,signal);signal.throwIfAborted();
  const review={id:`review_${this.options.digest(input.derivation).slice(0,48)}`,stage:phase.review.stage,document_revision:input.document.revision,artifacts:input.artifacts,summary:input.summary};
  state.undo_stack.push(state.document.revision);state.redo_stack=[];state.document=input.document;state.revision++;state.session.updated_at=this.options.clock.now().toISOString();
  phase.derivations=[...(phase.derivations??[]),{proof:input.derivation,review,publication_digest:identity,receipt_revision:state.revision,...(input.preview?{preview:input.preview}:{})}];phase.review=review;
  if(input.preview)phase.preview=input.preview;else delete phase.preview;
  state.session.pending_review=review;state.session.current_stage=review.stage;delete state.pipeline_stage_review;state.session.phase="awaiting_review";
  const receipt={schema_version:2 as const,operation_id:input.derivation.operation_id,command_identity:identity,revision:state.revision,document_revision:state.document.revision,current_stage:review.stage,phase:"awaiting_review" as const,pending_review:review};state.receipts.push(receipt);
  await this.options.authority.verifyDerivation(input.derivation,state,signal);signal.throwIfAborted();
  if(!await this.options.sessions.save(creationStateSchema.parse(state),input.expected_revision))throw new CreationSessionError("REVISION_CONFLICT");
  return receipt;
 }
 /** CAS publication must precede every producer call; an existing projection is never replaced. */
 async sealProduction(raw:{task_session_id:string;expected_revision:number;plan:ProductionPlan},signal:AbortSignal):Promise<ProductionPlan>{
  const plan=productionPlanSchema.parse(raw.plan),state=await this.options.sessions.get(raw.task_session_id),phase=state?.production_phase;
  if(!state||!phase)throw Error("production_plan_original_phase_missing");
  this.original(state,phase.proof);
  if(!this.options.authority.verifyPlan)throw Error("production_plan_authority_missing");
  if(phase.production){
   if(!same(phase.production,plan))throw Error("production_plan_original_conflict");
   if(await this.disposition({task_session_id:raw.task_session_id,phase:phase.proof},signal))throw Error("production_plan_current_confirmation_required");
   if(!same(plan.document,state.document))throw Error("production_plan_current_work_changed");
   await this.options.authority.verifyPlan(plan,state,signal);return phase.production;
  }
  if(state.revision!==raw.expected_revision)throw new CreationSessionError("REVISION_CONFLICT");
  const proof=phase.proof,operation=state.operations.find(value=>value.id===proof.pipeline_operation_id);
  if(plan.phase_id!==proof.phase_id||plan.request_digest!==proof.request_digest||plan.checkpoint_digest!==proof.checkpoint_digest||plan.prepared_document_digest!==proof.prepared_document_digest||plan.work.id!==state.document.id||plan.work.revision!==state.document.revision||plan.work.digest!==this.options.digest(state.document)||!same(plan.document,state.document)||plan.parent_allowance_digest!==this.options.digest(state.parent_allowance??operation?.authorization.parent_allowance??operation?.authorization))throw Error("production_plan_original_binding_mismatch");
  if(await this.disposition({task_session_id:raw.task_session_id,phase:proof},signal))throw Error("production_plan_current_confirmation_required");
  if(!this.options.authority.verifyPlan)throw Error("production_plan_authority_missing");
  await this.options.authority.verifyPlan(plan,state,signal);signal.throwIfAborted();
  phase.production=plan;state.revision++;state.session.updated_at=this.options.clock.now().toISOString();
  if(!await this.options.sessions.save(creationStateSchema.parse(state),raw.expected_revision))throw new CreationSessionError("REVISION_CONFLICT");
  return plan;
 }
 async disposition(input:{task_session_id:string;phase:CreationProductionPhaseProof},signal:AbortSignal):Promise<PipelineReviewV1|undefined>{
  const phase=creationProductionPhaseProofSchema.parse(input.phase),state=await this.options.sessions.get(input.task_session_id),publication=state?.production_phase;
  if(!state||!publication||!same(publication.proof,phase))throw Error("production_phase_publication_missing");
  this.original(state,phase);await this.options.authority.verify(phase,state,signal);
  const current=publication.derivations?.at(-1)?.proof.to??{revision:phase.prepared_document_revision,digest:phase.prepared_document_digest};
  if(state.document.revision!==current.revision||this.options.digest(state.document)!==current.digest)throw Error("production_phase_current_work_changed");
  for(const derivation of publication.derivations??[]){if(!this.options.authority.verifyDerivation)throw Error("production_phase_derivation_authority_missing");await this.options.authority.verifyDerivation(derivation.proof,state,signal);}
  if(canAdvanceCreationStage(state.session.execution_policy,publication.review.stage,state.document.revision)||state.session.confirmations.some(confirmation=>same({...confirmation,confirmed_at:undefined},{...publication.review,confirmed_at:undefined})))return undefined;
  if(!same(state.session.pending_review,publication.review)||state.session.phase!=="awaiting_review")throw Error("production_phase_current_review_missing");
  const artifacts=publication.review.artifacts.flatMap(ref=>{
   const artifact=state.document.artifacts.find(value=>value.id===ref.id&&value.revision===ref.revision);
   if(!artifact)throw Error("production_phase_review_artifact_missing");
   return artifact.kind==="text"?[]:[artifact.content];
  });
  if(publication.preview)artifacts.push(publication.preview);
  return pipelineReviewSchema.parse({schema_version:1,phase_id:phase.phase_id,stage:publication.review.stage,work:{id:state.document.id,revision:state.document.revision},request_digest:phase.request_digest,checkpoint_digest:phase.checkpoint_digest,artifacts:artifacts.filter((artifact,index)=>artifacts.findIndex(value=>same(value,artifact))===index)});
 }
}

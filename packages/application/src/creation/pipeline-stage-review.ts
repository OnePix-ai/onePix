import {z} from "zod";
import {canAdvanceCreationStage,creationApplicableStages,pipelineReviewSchema,taskSessionIdSchema,type PipelineReviewV1} from "@onepix/domain";
import {canonicalCreationValue,creationStateSchema,CreationSessionError,type CreationSessionStore,type CreationStateV2} from "./contracts.js";
import {creationPipelineStageReviewSchema,type CreationPipelineStageReview} from "./pipeline-stage-review-contracts.js";
const inputSchema=z.object({task_session_id:taskSessionIdSchema,expected_revision:z.number().int().safe().nonnegative(),proof:creationPipelineStageReviewSchema}).strict(),same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
interface Options {sessions:CreationSessionStore;clock:{now():Date};digest(value:unknown):string;authority:{verify(proof:CreationPipelineStageReview,state:CreationStateV2,signal:AbortSignal):Promise<void>};}
export class CreationPipelineStageReviewService {
 readonly options:Options;
 constructor(options:Options){this.options=options;}
 async publish(raw:unknown,signal:AbortSignal):Promise<PipelineReviewV1|undefined>{
  const input=inputSchema.parse(raw),proof=input.proof,state=await this.options.sessions.get(input.task_session_id);if(!state)throw new CreationSessionError("NOT_FOUND");signal.throwIfAborted();
  const operation=state.operations.find(row=>row.id===proof.operation_id);
  if(!operation||operation.capability!==proof.pipeline_id||operation.input_digest!==proof.request_digest||!operation.dispatched_at||operation.cancel_requested_at||!["dispatched","running"].includes(operation.status)||state.operations.some(row=>row.id!==operation.id&&["prepared","dispatched","running","unknown"].includes(row.status)))throw Error("production_stage_original_operation");
  if(state.document.id!==proof.work.id||state.document.revision!==proof.work.revision||this.options.digest(state.document)!==proof.work.digest||!creationApplicableStages(state.document.work_kind).includes(proof.stage))throw Error("production_stage_work_changed");
  await this.options.authority.verify(proof,state,signal);signal.throwIfAborted();
  if(canAdvanceCreationStage(state.session.execution_policy,proof.stage,proof.work.revision)){if(state.session.pending_review)throw Error("production_stage_pending_review");return undefined;}
  const review={id:proof.phase_id,stage:proof.stage,document_revision:proof.work.revision,artifacts:[],summary:proof.summary},publication=pipelineReviewSchema.parse({schema_version:1,phase_id:proof.phase_id,stage:proof.stage,work:{id:proof.work.id,revision:proof.work.revision},request_digest:proof.request_digest,checkpoint_digest:proof.checkpoint_digest,artifacts:proof.artifacts});
  if(state.pipeline_stage_review&&same(state.pipeline_stage_review,proof)){
   if(state.session.confirmations.some(value=>same({...value,confirmed_at:undefined},{...review,confirmed_at:undefined})))return undefined;
   if(same(state.session.pending_review,review))return publication;throw Error("production_stage_confirmation_required");
  }
  if(state.revision!==input.expected_revision)throw new CreationSessionError("REVISION_CONFLICT");if(state.session.pending_review)throw Error("production_stage_pending_review");
  state.pipeline_stage_review=proof;state.session.current_stage=proof.stage;state.session.phase="awaiting_review";state.session.pending_review=review;state.revision++;state.session.updated_at=this.options.clock.now().toISOString();
  await this.options.authority.verify(proof,state,signal);signal.throwIfAborted();if(!await this.options.sessions.save(creationStateSchema.parse(state),input.expected_revision))throw new CreationSessionError("REVISION_CONFLICT");return publication;
 }
}

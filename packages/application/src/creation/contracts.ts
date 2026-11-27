import {productionRevisionAttemptSchema} from "./production-revision-contracts.js";
import {productionRepairUsageSchema} from "./allowance-contracts.js";
import {creationPipelineStageReviewSchema} from "./pipeline-stage-review-contracts.js";
import { creationProductionPhasePublicationSchema } from "./production-phase-review.js";
import { canonicalCreationValue } from "./canonical-value.js";
export { canonicalCreationValue } from "./canonical-value.js";
import {creationRepairAttemptSchema} from "./repair-contracts.js";
import { creationParentAllowanceSchema, creationCostPolicySchema } from "@onepix/domain";
import {creationQualityPublicationSchema} from "./quality-contracts.js";
import { z } from "zod";
import {
  artifactRefSchema, resourceRefSchema, taskIdSchema, onePixErrorCodeSchema,
  creationArtifactRevisionRefSchema,
  creationDocumentSchema,
  creationCommonWorkSchema,
  creationEditSchema,
  creationStageSchema,
  executionPolicySchema,
  projectIdSchema,
  taskSessionIdSchema,
  type CreationDocumentV2,
  type TaskSessionId,
} from "@onepix/domain";
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const identifier = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/u);
const timestamp = z.iso.datetime();
const phase = z.enum(["working", "awaiting_review", "completed"]);
export const creationReviewSchema = z.object({
  id: identifier,
  stage: creationStageSchema,
  document_revision: revision,
  artifacts: z.array(creationArtifactRevisionRefSchema),
  summary: z.string().max(32768)
}).strict();
export const creationConfirmationSchema = creationReviewSchema.extend({
  confirmed_at: timestamp
}).strict();
export const creationOperationCostSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("known"), microunits: revision }).strict(),
  z.object({ kind: z.literal("unknown") }).strict()
]);
export const creationModelCallInputSchema=z.object({task_session_id:taskSessionIdSchema,call_id:identifier,kind:z.enum(["main","auxiliary","batch_provider"]),request_digest:z.string().regex(/^[a-f0-9]{64}$/u),model_digest:z.string().regex(/^[a-f0-9]{64}$/u),estimated_cost:creationOperationCostSchema}).strict();
const creationModelCallSchema=creationModelCallInputSchema.omit({task_session_id:true}).extend({created_at:timestamp}).strict();
const observationFields = {
  provider_receipt: z.string().min(1).max(65536).optional(),
  actual_cost_microunits: revision.optional()
};
const providerRejectionSchema=z.object({category:z.enum(["invalid_request","permission","quota","content_policy","upstream","unknown"]),http_status:z.number().int().min(100).max(599).optional()}).strict();
const creationOutcomeErrorSchema=z.object({code:onePixErrorCodeSchema,retryable:z.boolean(),provider_rejection:providerRejectionSchema.optional()}).strict().refine(error=>!error.provider_rejection||["PROVIDER_REJECTED","AUTH_FAILED","PROVIDER_RATE_LIMITED","PROVIDER_TRANSIENT"].includes(error.code),"provider_rejection_requires_provider_error");
export const creationOperationOutcomeSchema = z.discriminatedUnion("status", [
  z.object({ ...observationFields, status: z.literal("succeeded"), artifacts: z.array(artifactRefSchema),results:z.array(resourceRefSchema).max(128).optional(),stage_preview:z.literal(true).optional() }).strict(),
  z.object({ ...observationFields, status: z.literal("running") }).strict(),
  z.object({ ...observationFields, status: z.literal("failed"), error: creationOutcomeErrorSchema.optional() }).strict(),
  z.object({ ...observationFields, status: z.literal("cancelled") }).strict(),
  z.object({ ...observationFields, status: z.literal("unknown") }).strict()
]);
const preparationFields = {
  stage: creationStageSchema,
  document_revision: revision,
  input_revision: revision,
  input_digest: z.string().regex(/^[a-f0-9]{64}$/u),
  command_input_digest: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  admission_digest: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  capability: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_.-]+$/u),
  resource_versions: creationCommonWorkSchema.shape.resource_bindings,
  estimated_cost: creationOperationCostSchema
};
export const creationProviderCallSchema=z.object({
  production_revision:z.object({attempt_id:z.string().regex(/^[a-f0-9]{64}$/u),node_id:identifier}).strict().optional(),
 id:identifier,provider_task_id:taskIdSchema,capability:preparationFields.capability,request_digest:z.string().regex(/^[a-f0-9]{64}$/u),provider_snapshot_digest:z.string().regex(/^[a-f0-9]{64}$/u),estimated_cost:creationOperationCostSchema,
 status:z.enum(["dispatched","succeeded","failed","unknown"]),created_at:timestamp,updated_at:timestamp,result_ref:resourceRefSchema.optional(),actual_cost_microunits:revision.optional(),
}).strict().refine(v=>(v.status!=="succeeded"||!!v.result_ref)&&(!v.result_ref||v.result_ref.task_id===v.provider_task_id),"provider_result_task_mismatch");
export type CreationProviderCallV1=z.infer<typeof creationProviderCallSchema>;
export const creationProviderCallInputSchema=z.object(creationProviderCallSchema.shape).pick({provider_task_id:true,capability:true,request_digest:true,provider_snapshot_digest:true,estimated_cost:true,production_revision:true}).extend({task_session_id:taskSessionIdSchema,operation_id:identifier,call_id:identifier}).strict();
export const creationProviderCallSettlementSchema=z.object({task_session_id:taskSessionIdSchema,operation_id:identifier,call_id:identifier,request_digest:z.string().regex(/^[a-f0-9]{64}$/u),status:z.enum(["succeeded","failed","unknown"]),result_ref:resourceRefSchema.optional(),actual_cost_microunits:revision.optional()}).strict();
export const creationOperationSchema = z.object({
  id: identifier,
  ...preparationFields,
  provider_id: identifier,
  provider_calls:z.array(creationProviderCallSchema).min(1).optional(),
  authorization: z.object({ preplan_analysis:z.literal(true).optional(), preplan_composition:z.literal(true).optional(), parent_allowance:creationParentAllowanceSchema.optional(), allowance_owner_digest:z.string().regex(/^[a-f0-9]{64}$/u).optional(), grant_digest:z.string().regex(/^[a-f0-9]{64}$/u).optional(), input_revision: revision, approved_plan_revision: revision.nullable(), max_calls: revision.nullable(), max_tool_calls:revision.min(1).nullable().optional(),max_no_progress_retries:z.number().int().min(0).max(10).optional(), max_cost_microunits: revision, cost_policy: creationCostPolicySchema.optional() }).strict(),
  status: z.enum(["prepared", "dispatched", "running", "succeeded", "failed", "cancelled", "unknown"]),
  created_at: timestamp,
  updated_at: timestamp,
  observed_cost_microunits: revision.optional(),
  dispatched_at: timestamp.optional(),
  cancel_requested_at: timestamp.optional(),
  provider_receipt: observationFields.provider_receipt,
  outcome: creationOperationOutcomeSchema.optional(),
  late_outcome: creationOperationOutcomeSchema.optional()
}).strict().superRefine((operation, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: "custom", message });
  const dispatched = operation.dispatched_at !== undefined;
  if(operation.provider_calls?.length&&!dispatched)issue("Nested calls require a dispatched owner");
  if(new Set(operation.provider_calls?.map(call=>call.id)).size!==(operation.provider_calls?.length??0))issue("Duplicate provider call");
  if (operation.status === "prepared" && dispatched) issue("Prepared operation cannot be dispatched");
  if (operation.status !== "prepared" && operation.status !== "cancelled" && !dispatched) issue("Provider state requires durable dispatch evidence");
  if (!dispatched && (operation.outcome || operation.late_outcome || operation.provider_receipt || operation.observed_cost_microunits !== undefined)) issue("Provider observations require dispatch evidence");
  if ((operation.status === "succeeded" || operation.status === "failed" || operation.status === "running" || operation.status === "unknown") && operation.outcome?.status !== operation.status) issue("Operation status must match its observation");
  if (operation.late_outcome && operation.status !== "cancelled") issue("Only cancelled operations retain a late candidate");
});
const scopeFields = {
  scope: z.enum(["project", "global"]),
  project_id: projectIdSchema.optional()
};
function validScope(value: {
  scope: "project" | "global";
  project_id?: string | undefined;
}) {
  return (value.scope === "project") === (value.project_id !== undefined);
}
export const creationSessionSchema = z.object({
  task_session_id: taskSessionIdSchema,
  ...scopeFields,
  execution_policy: executionPolicySchema,
  current_stage: creationStageSchema,
  phase,
  pending_review: creationReviewSchema.optional(),
  confirmations: z.array(creationConfirmationSchema),
  resource_catalog_revision: revision,
  created_at: timestamp,
  updated_at: timestamp
}).strict().refine(validScope, "Scope must match project identity");
export const creationMutationReceiptSchema = z.object({
  schema_version: z.literal(2),
  operation_id: identifier,
  command_identity: z.string().regex(/^[a-f0-9]{64}$/u),
  revision,
  document_revision: revision,
  current_stage: creationStageSchema,
  phase,
  pending_review: creationReviewSchema.optional()
}).strict();
export const expandCreationAllowanceSchema=z.object({task_session_id:taskSessionIdSchema,operation_id:identifier,expected_revision:revision,expected_allowance_version:revision,max_calls:revision.min(1).nullable(),max_tool_calls:revision.min(1).nullable().optional(),max_no_progress_retries:z.number().int().min(0).max(10).optional(),cost_policy:creationCostPolicySchema.optional()}).strict();
export const creationAllowanceChangeSchema=z.object({schema_version:z.literal(1),operation_id:identifier,request:expandCreationAllowanceSchema,request_digest:z.string().regex(/^[a-f0-9]{64}$/u),at:timestamp,before:creationParentAllowanceSchema,after:creationParentAllowanceSchema}).strict();
export const creationStateSchema = z.object({
  schema_version: z.literal(2),
  revision,
  document: creationDocumentSchema,
  initial_work_kinds:z.array(z.enum(["video","asset_preparation","series"])).min(1).max(3).optional(),
  session: creationSessionSchema,
  undo_stack: z.array(revision),
  redo_stack: z.array(revision),
  receipts: z.array(creationMutationReceiptSchema),
  parent_allowance:creationParentAllowanceSchema.optional(),
  model_calls:z.array(creationModelCallSchema).optional(),
  tool_calls:z.array(z.object({call_id:identifier,request_digest:z.string().regex(/^[a-f0-9]{64}$/u),created_at:timestamp}).strict()).optional(),
  allowance_changes:z.array(creationAllowanceChangeSchema).max(1000).optional(),
  operations: z.array(creationOperationSchema)
  ,quality_reports:z.array(creationQualityPublicationSchema).max(1024).optional(),
  production_phase:z.lazy(()=>creationProductionPhasePublicationSchema).optional(),
  pipeline_stage_review:creationPipelineStageReviewSchema.optional(),
  pending_continuity_analysis:z.object({pipeline_operation_id:identifier,document_revision:revision,adoption_journal_revision:revision.nullable().optional()}).strict().optional(),
  production_repair_usage:productionRepairUsageSchema.optional(),
  production_revision_attempts:z.array(productionRevisionAttemptSchema).max(3).optional(),
  repair_attempts:z.array(creationRepairAttemptSchema).max(1024).optional(),
  current_quality:creationQualityPublicationSchema.optional()
}).strict().superRefine((state, ctx) => {
  const issue = (message: string) => ctx.addIssue({
    code: "custom",
    message
  });
  const changes=state.allowance_changes??[];
  const pendingContinuity=state.pending_continuity_analysis;
  if(pendingContinuity&&(state.document.work_kind!=="video"||pendingContinuity.document_revision!==state.document.revision||state.session.current_stage!=="final"||state.session.phase!=="working"||state.session.pending_review||!state.operations.some(operation=>operation.id===pendingContinuity.pipeline_operation_id&&operation.status==="succeeded"&&operation.outcome?.status==="succeeded")))issue("Pending continuity analysis must name the exact adopted final output and succeeded producer");
  if(new Set(state.model_calls?.map(call=>call.call_id)).size!==(state.model_calls?.length??0))issue("Duplicate model call reservation");
  if(new Set(state.tool_calls?.map(call=>call.call_id)).size!==(state.tool_calls?.length??0))issue("Duplicate tool call reservation");
  if(changes.length&&(!state.parent_allowance||canonicalCreationValue(changes.at(-1)!.after)!==canonicalCreationValue(state.parent_allowance)))issue("Allowance audit must end at the current ceiling");
  if(new Set(changes.map(change=>change.operation_id)).size!==changes.length)issue("Duplicate allowance change");
  for(const [index,change] of changes.entries()){
    const request=change.request;
    const expectedCostPolicy=request.cost_policy??change.before.cost_policy;
    if(request.task_session_id!==state.session.task_session_id||request.operation_id!==change.operation_id||request.expected_allowance_version!==change.before.version||request.expected_revision>=state.revision||index>0&&request.expected_revision<=changes[index-1]!.request.expected_revision||request.max_calls!==change.after.max_calls||request.max_tool_calls!==undefined&&request.max_tool_calls!==change.after.max_tool_calls||canonicalCreationValue(expectedCostPolicy)!==canonicalCreationValue(change.after.cost_policy)||request.cost_policy===undefined&&change.before.max_cost_microunits!==change.after.max_cost_microunits)issue("Allowance request proof mismatch");
    if(change.after.max_tool_calls!==undefined&&change.after.max_tool_calls!==null&&((change.before.max_tool_calls??null)===null||change.after.max_tool_calls<change.before.max_tool_calls!)||change.after.owner_id!==change.before.owner_id||change.after.version!==change.before.version+1||change.after.max_calls!==null&&(change.before.max_calls===null||change.after.max_calls<change.before.max_calls)||index>0&&canonicalCreationValue(changes[index-1]!.after)!==canonicalCreationValue(change.before))issue("Allowance audit is discontinuous");
  }
  for (const revisions of [state.undo_stack, state.redo_stack]) {
    if (revisions.some(value => value >= state.document.revision)) {
      issue("History must reference older documents");
    }
  }
  if (new Set(state.receipts.map(r => r.operation_id)).size !== state.receipts.length || new Set(state.operations.map(o => o.id)).size !== state.operations.length) {
    issue("Duplicate operation identity");
  }
  if (state.operations.some(operation => operation.document_revision > state.document.revision)) issue("Operation cannot pin a future document");
  const pending = state.session.pending_review;
  if ((state.session.phase === "awaiting_review") !== (pending !== undefined))
    issue("Review phase must match pending review");
  if (state.session.phase === "completed" && state.session.current_stage !== "final")
    issue("Only final stage can complete");
  if (pending && (pending.document_revision !== state.document.revision || pending.stage !== state.session.current_stage || pending.artifacts.some(ref => !state.document.artifacts.some(a => a.id === ref.id && a.revision === ref.revision)))) {
    issue("Pending review must resolve current content and stage");
  }
});
const common = {
  task_session_id: taskSessionIdSchema,
  expected_revision: revision,
  operation_id: identifier
};
export const creationOperationCommandSchema = z.object(common).strict();
export const prepareCreationOperationInputSchema = z.object({ ...common, ...preparationFields }).strict();
export const recordCreationOperationOutcomeInputSchema = z.object({ ...common, outcome: z.unknown() }).strict();
export const creationOperationAuthorizationSchema = z.object({
  preplan_analysis:z.literal(true).optional(),
  preplan_composition:z.literal(true).optional(),
  parent_allowance:creationParentAllowanceSchema.optional(),
  allowance_owner_digest:z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  grant_digest:z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  ...scopeFields,
  capabilities: z.array(preparationFields.capability),
  input_revision: revision,
  approved_plan_revision: revision.nullable(),
  max_calls: revision.nullable(),
  max_tool_calls: revision.min(1).nullable().optional(),
  max_no_progress_retries:z.number().int().min(0).max(10).optional(),
  max_cost_microunits: revision,
  cost_policy: creationCostPolicySchema.optional()
}).strict().refine(validScope, "Scope must match project identity");
export type CreationOperationCommand = z.infer<typeof creationOperationCommandSchema>;
export type PrepareCreationOperationInput = z.infer<typeof prepareCreationOperationInputSchema>;
export type RecordCreationOperationOutcomeInput = z.infer<typeof recordCreationOperationOutcomeInputSchema>;
export type CreationOperationOutcome = z.infer<typeof creationOperationOutcomeSchema>;
export type CreationOperationAuthorization = z.infer<typeof creationOperationAuthorizationSchema>;
export const createCreationSessionInputSchema = z.object({
  task_session_id: taskSessionIdSchema,
  ...scopeFields,
  document: creationDocumentSchema,
  execution_policy: executionPolicySchema,
  resource_catalog_revision: revision,
  initial_work_kinds:z.array(z.enum(["video","asset_preparation","series"])).min(1).max(3).optional()
}).strict().refine(validScope, "Scope must match project identity");
export const creationEditInputSchema = z.object({
  ...common,
  edit: creationEditSchema
}).strict();
export const reviseCreationDocumentInputSchema = z.object({
  ...common,
  document: creationDocumentSchema
}).strict();
export const submitCreationReviewInputSchema = z.object({
  ...common,
  stage: creationStageSchema,
  document_revision: revision,
  artifacts: z.array(creationArtifactRevisionRefSchema),
  summary: z.string().max(32768)
}).strict();
export const confirmCreationReviewInputSchema = z.object({
  ...common,
  stage: creationStageSchema,
  document_revision: revision
}).strict();
export const setCreationPolicyInputSchema = z.object({
  ...common,
  execution_policy: executionPolicySchema
}).strict();
export const creationHistoryInputSchema = z.object({...common, document_revision: revision.optional()}).strict();
export const beginDirectGenerationInputSchema = z.object({
  ...common,
  schema_version: z.literal(1),
  task_id: taskIdSchema,
  request_digest: z.string().regex(/^[a-f0-9]{64}$/u),
  document_revision: revision,
  native_form: z.literal(true).optional(),
  style: z.object({
    bindings: creationCommonWorkSchema.shape.resource_bindings.refine(bindings =>
      bindings.every(binding => binding.ref.kind === "style" && binding.target_shot_id === undefined)),
    selection: creationCommonWorkSchema.shape.style_selection,
  }).strict().optional(),
}).strict();
export type CreationStateV2 = z.infer<typeof creationStateSchema>;
export type CreationSessionV1 = z.infer<typeof creationSessionSchema>;
export type CreationMutationReceiptV2 = z.infer<typeof creationMutationReceiptSchema>;
export type CreationOperationV1 = z.infer<typeof creationOperationSchema>;
export type CreateCreationSessionInput = z.infer<typeof createCreationSessionInputSchema>;
export type CreationEditInput = z.infer<typeof creationEditInputSchema>;
export type ReviseCreationDocumentInput = z.infer<typeof reviseCreationDocumentInputSchema>;
export type SubmitCreationReviewInput = z.infer<typeof submitCreationReviewInputSchema>;
export type ConfirmCreationReviewInput = z.infer<typeof confirmCreationReviewInputSchema>;
export type SetCreationPolicyInput = z.infer<typeof setCreationPolicyInputSchema>;
export type CreationHistoryInput = z.infer<typeof creationHistoryInputSchema>;
export type BeginDirectGenerationInput = z.infer<typeof beginDirectGenerationInputSchema>;
export interface CreationSessionStore {
  getHistorical?(id:TaskSessionId):Promise<import("@onepix/domain").HistoricalCreationProjectionV1|undefined>;
  get(id: TaskSessionId): Promise<CreationStateV2 | undefined>;
  getDocument(id: TaskSessionId, revision: number): Promise<CreationDocumentV2 | undefined>;
  save(state: CreationStateV2, expectedRevision: number | null, admission?: CreationCommitAdmission): Promise<boolean>;
}
/** Trusted original owner admission, never serialized into request or task data. */
export interface CreationCommitAdmission {
  readonly signal: AbortSignal;
  verify(): Promise<void>;
  assertActive?(): void;
}
export async function checkCreationCommitAdmission(admission?: CreationCommitAdmission): Promise<void> {
  admission?.signal.throwIfAborted();
  await admission?.verify();
  admission?.signal.throwIfAborted();
  admission?.assertActive?.();
}
export type CreationSessionErrorCode = "NOT_FOUND" | "REVISION_CONFLICT" | "OPERATION_ID_REUSED" | "REVIEW_CONFLICT" | "ACTIVE_OPERATION" | "INVALID_STATE" | "AUTHORIZATION_DENIED" | "BUDGET_EXCEEDED";
type CreationProposalConflict = "locked_continuity_scope" | "locked_shot_identity" | "locked_shot_visual" | "locked_shot_duration" | "locked_shot_caption" | "locked_asset_source" | "locked_asset_invariant";
export class CreationSessionError extends Error {
  readonly proposal_conflict?: CreationProposalConflict | undefined;
  readonly code: CreationSessionErrorCode;
  readonly affected_ids: readonly string[];
  constructor(code: CreationSessionErrorCode, affectedIds: readonly string[] = [], proposal_conflict?: CreationProposalConflict) {
    super(code);
    this.proposal_conflict = proposal_conflict;
    this.name = "CreationSessionError";
    this.code = code;
    this.affected_ids = affectedIds;
  }
}

/** Host proof that the model adapter was never invoked; never infer this from a transport error. */
export class CreationModelNotDispatchedError extends Error {
  readonly reason: "model_not_dispatched" | "model_authorization_denied";
  constructor(reason: CreationModelNotDispatchedError["reason"] = "model_not_dispatched") {
    super(reason);
    this.name = "CreationModelNotDispatchedError";
    this.reason = reason;
  }
}

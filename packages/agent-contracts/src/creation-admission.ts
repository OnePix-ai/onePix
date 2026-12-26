import {resourceRefSchema,creationAnalysisScopeSchema} from "@onepix/domain";
import {creationResourceSelectionIntentSchema} from "./creation-resource-selection.js";
import { creationParentAllowanceSchema, creationResearchAuthorizationSchema, taskSessionSchema, creationAuthorizationSchema, creationCostPolicySchema } from "@onepix/domain";
import { workspaceOutputOwnerRefSchema } from "./workspace.js";
import { creationAppliedResourceProofsSchema } from "./creation-port.js";
import { z } from "zod";
import { taskDisplayTitleSchema, taskOutputPolicySchema, manualTaskCreationDraftSchema, taskAgentCompositionSchema, executionPolicySchema, creationDocumentSchema, pipelineRequestSchema, projectIdSchema, taskIdSchema, taskSessionIdSchema } from "@onepix/domain";
import { creationLocalToolPolicySchema } from "./creation-local-tools.js";
import { agentPlanBundleSchema } from "./session.js";
import { preflightJsonValue } from "./safety.js";
function bounded<T extends z.ZodType>(schema: T) {
  return z.preprocess((value, ctx) => {
    const result = preflightJsonValue(value, {
      maxSerializedBytes: 8 * 1024 * 1024,
      maxStringBytes: 1024 * 1024,
      maxDepth: 80,
      maxNodes: 200000,
      maxObjectKeys: 8192,
      maxArrayItems: 16384
    });
    if (result.ok) return result.value;
    ctx.addIssue({
      code: "custom",
      message: "admission_limit"
    });
    return z.NEVER;
  }, schema);
}
const revision = z.number().int().safe().nonnegative();
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const id = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/u);
const fields = {
  series_parent:z.object({task_id:taskIdSchema,operation_id:id,identity_digest:digest,plan:resourceRefSchema,node_id:id}).strict().optional(),
  analysis_scope:creationAnalysisScopeSchema.optional(),
  parent_allowance:creationParentAllowanceSchema.optional(),
  batch_budget_owner:z.object({task_session_id:taskSessionIdSchema,identity_digest:digest,batch_id:taskIdSchema}).strict().optional(),
  resource_selection_intent:creationResourceSelectionIntentSchema.optional(),
  workspace_output_owner: workspaceOutputOwnerRefSchema.optional(),
  local_tool_policy: creationLocalToolPolicySchema.optional(),
  batch_parent: z.object({
    operation_id: id,
    task_id: taskIdSchema,
    bundle_digest: digest,
    child_index: revision
  }).strict().optional(),
  operation_id: id,
  task_id: taskIdSchema,
  task_session_id: taskSessionIdSchema,
  scope: z.enum(["global", "project"]),
  project_id: projectIdSchema.optional(),
  provider_snapshot: z.object({
    id: z.string().min(1).max(128),
    digest
  }).strict().optional(),
  input_revision: revision,
  document: creationDocumentSchema,
  resource_catalog_revision: revision,
  request: pipelineRequestSchema.refine(value => value.pipeline_id !== "batch", "direct_video_request_required"),
  resources: creationAppliedResourceProofsSchema(128),
  models: z.array(z.object({
    capability: z.string().min(1).max(128),
    profile_id: id,
    model_id: z.string().min(1).max(256),
    digest
  }).strict()).max(32),
  budget: z.object({
    max_calls: revision.min(1).nullable(),
    max_tool_calls: revision.min(1).nullable().optional(),
    max_no_progress_retries: z.number().int().min(0).max(10).optional(),
    cost_policy: creationCostPolicySchema.optional(),
    max_cost_microunits: revision
  }).strict(),
  estimated_cost: z.discriminatedUnion("kind", [z.object({
    kind: z.literal("known"),
    microunits: revision
  }).strict(), z.object({
    kind: z.literal("unknown")
  }).strict()])
};
export const creationDirectInputSchema = bounded(z.object(fields).strict().refine(value => value.scope === "project" === (value.project_id !== undefined), "scope_mismatch"));
const executionRequest = z.union([fields.request, z.object({
  kind: z.literal("batch"),
  input: z.record(z.string(), z.json())
}).strict()]);
export const creationPlanInputSchema = bounded(z.object({
  ...fields,
  request: executionRequest
}).strict().refine(value => value.scope === "project" === (value.project_id !== undefined), "scope_mismatch"));
export type CreationPlanInput = z.infer<typeof creationPlanInputSchema>;
const admission = z.object({
  ...fields,
  request: executionRequest,
  schema_version: z.literal(2),
  intent_journal_revision: revision.nullable(),
  input_digest: digest,
  identity_digest: digest,
  admitted_at: z.iso.datetime(),
  source: z.discriminatedUnion("kind", [z.object({kind:z.literal("series_child"),execution_policy:executionPolicySchema}).strict(),z.object({
    kind: z.literal("direct")
  }).strict(), z.object({
    kind: z.literal("stage"),
    continuation_id: z.string().min(1).max(128),
    action_event_id: z.string().min(1).max(128),
    action_digest: digest,
    decision_event_id: z.string().min(1).max(128),
    decision_digest: digest,
    command_input_digest: digest,
    model_digest: digest,
    execution_policy: executionPolicySchema,
    authorization: z.object({ kind: z.enum(["initialization", "approved_plan", "intent"]), operation_id: id, identity_digest: digest, approved_plan_revision: revision.nullable(), preplan_composition: z.literal(true).optional() }).strict(),
  }).strict(), z.object({
    kind: z.literal("approved_plan"),
    // Missing on retained records; absence cannot prove a standalone planning origin.
    planning_origin: z.enum(["standalone", "task_bound"]).optional(),
    plan_revision: revision,
    bundle: agentPlanBundleSchema,
    approval_id: id,
    approved_at: z.iso.datetime()
  }).strict()])
}).strict().refine(value=>(value.source.kind==="series_child")===Boolean(value.series_parent),"series_child_native_source_required").refine(value => value.scope === "project" === (value.project_id !== undefined), "scope_mismatch").refine(value => value.source.kind !== "direct" || !("kind" in value.request), "direct_batch_forbidden").refine(value => {
  if (value.source.kind !== "stage" || !value.source.authorization.preplan_composition) return true;
  const { authorization, execution_policy } = value.source;
  return authorization.kind === "intent" && authorization.approved_plan_revision === null &&
    execution_policy.mode === "plan_review" && execution_policy.approved_plan_revision === null &&
    !("kind" in value.request) && value.request.pipeline_id === "creation.compose" && !value.provider_snapshot &&
    value.estimated_cost.kind === "known" && value.estimated_cost.microunits === 0;
}, "preplan_composition_requires_local_intent");
export const creationAdmissionSchema = z.preprocess((value, ctx) => {
  const result = preflightJsonValue(value, {
    maxSerializedBytes: 8 * 1024 * 1024,
    maxStringBytes: 1024 * 1024,
    maxDepth: 80,
    maxNodes: 200000,
    maxObjectKeys: 8192,
    maxArrayItems: 16384
  });
  if (result.ok) return result.value;
  ctx.addIssue({
    code: "custom",
    message: "admission_limit"
  });
  return z.NEVER;
}, admission);
export type CreationDirectInput = z.infer<typeof creationDirectInputSchema>;
export type CreationAdmissionV2 = z.infer<typeof creationAdmissionSchema>;
/** Immutable evidence only: the creation aggregate remains the sole mutable work owner. */
export interface CreationAdmissionStore {
  get(operationId: string): Promise<CreationAdmissionV2 | undefined>;
  save(admission: CreationAdmissionV2): Promise<CreationAdmissionV2>;
}
const initializationFields = {
  analysis_scope:creationAnalysisScopeSchema.optional(),
  resource_selection_intent:creationResourceSelectionIntentSchema.optional(),
  research_authorization: creationResearchAuthorizationSchema.optional(),
  creation_authorization: creationAuthorizationSchema.optional(),
  local_tool_policy: fields.local_tool_policy,
  operation_id: id,
  task_session_id: taskSessionIdSchema,
  scope: fields.scope,
  project_id: fields.project_id,
  kind: z.enum(["agent", "manual"]),
  display_title: taskDisplayTitleSchema,
  output_policy: taskOutputPolicySchema,
  manual_draft: manualTaskCreationDraftSchema.optional(),
  agent_composition: taskAgentCompositionSchema.optional(),
  initial_message: z.string().min(1).max(65536).optional(),
  history_references_digest: digest.optional(),
  document: creationDocumentSchema,
  execution_policy: executionPolicySchema,
  resource_catalog_revision: revision,
  resources: fields.resources,
  models: fields.models,
  budget: fields.budget
};
export const creationInitializationInputSchema = bounded(z.object(initializationFields).strict().refine(value => value.scope === "project" === (value.project_id !== undefined), "scope_mismatch"));
export const creationInitializationSchema = bounded(z.object({
  ...initializationFields,
  schema_version: z.literal(2),
  identity_digest: digest,
  created_at: z.iso.datetime()
}).strict().refine(value => value.scope === "project" === (value.project_id !== undefined), "scope_mismatch"));
export const creationIntentGrantSchema = bounded(z.object({
  ...initializationFields,
  isolated_cloud_operation: id.optional(),
  retained_final_composition: z.literal(true).optional(),
  retained_final_audio_base: z.object({document_revision:revision,document_digest:digest}).strict().optional(),
  retained_resource_readiness:z.object({owner:z.object({kind:z.enum(["initialization","intent"]),operation_id:id,identity_digest:digest}).strict(),operation_id:id,document_revision:revision}).strict().optional(),
  creation_authorization: creationAuthorizationSchema,
  schema_version:z.literal(2), identity_digest:digest, request_digest:digest,
  created_at:z.iso.datetime(),
  user_event_id:id,
  original_metadata: taskSessionSchema,
  original_owner:z.object({source:z.enum(["initialization","admission"]),operation_id:id,identity_digest:digest}).strict(),
}).strict().refine(value => value.scope === "project" === (value.project_id !== undefined), "scope_mismatch").refine(value =>
  !value.isolated_cloud_operation || value.creation_authorization.capabilities.length === 1 &&
    value.creation_authorization.capabilities[0] === "creation.compose" && !value.research_authorization &&
    value.agent_composition && "file_references" in value.agent_composition &&
    value.agent_composition.file_references?.some(ref=>ref.kind==="video"),
"isolated_cloud_operation_requires_local_clip").refine(value =>
  !value.retained_final_composition || value.document.work_kind === "video" && value.execution_policy.mode === "plan_review" &&
    value.execution_policy.approved_plan_revision === null && value.creation_authorization.capabilities.includes("creation.compose"),
"retained_final_composition_requires_local_intent").refine(value =>
  !value.retained_final_audio_base || value.retained_final_composition === true &&
    value.retained_final_audio_base.document_revision < value.document.revision,
"retained_final_audio_base_requires_earlier_composition"));
export type CreationIntentGrantV2 = z.infer<typeof creationIntentGrantSchema>;

export type CreationInitializationInput = z.infer<typeof creationInitializationInputSchema>;
export type CreationInitializationV2 = z.infer<typeof creationInitializationSchema>;
export interface CreationInitializationStore {
  get(taskSessionId: string): Promise<CreationInitializationV2 | undefined>;
  save(initialization: CreationInitializationV2): Promise<CreationInitializationV2>;
}
export const creationPlanningAttemptSchema = bounded(z.object({
  schema_version: z.literal(2),
  operation_id: id,
  task_session_id: taskSessionIdSchema,
  scope: z.enum(["global", "project"]),
  project_id: projectIdSchema.optional(),
  document: creationDocumentSchema,
  input_revision: revision,
  aggregate_revision: revision,
  model_call_count: revision.optional(),
  series_iteration_digest: digest.optional(),
  metadata_revision: revision,
  resource_catalog_revision: revision,
  journal_revision: revision.nullable(),
  request_digest: digest,
  created_at: z.iso.datetime()
}).strict().superRefine((value, ctx) => {
  if (value.scope === "project" !== (value.project_id !== undefined)) ctx.addIssue({
    code: "custom",
    message: "planning_scope_mismatch"
  });
  if (value.input_revision !== value.document.revision) ctx.addIssue({
    code: "custom",
    message: "planning_revision_mismatch"
  });
}));
export const creationPlanningBindingSchema = bounded(z.object({
  schema_version: z.literal(2),
  attempt: creationPlanningAttemptSchema,
  agent_session_id: z.string().regex(/^agt_[a-f0-9]{32}$/u),
  plan_id: z.string().regex(/^pln_[a-f0-9]{32}$/u),
  bundle_digest: digest,
  context_digest: digest,
  created_at: z.iso.datetime()
}).strict());
export type CreationPlanningAttemptV2 = z.infer<typeof creationPlanningAttemptSchema>;
export type CreationPlanningBindingV2 = z.infer<typeof creationPlanningBindingSchema>;
export interface CreationPlanningStore {
  getAttempt(operationId: string): Promise<CreationPlanningAttemptV2 | undefined>;
  getResult(operationId: string): Promise<CreationPlanningBindingV2 | undefined>;
  getBinding(agentSessionId: string): Promise<CreationPlanningBindingV2 | undefined>;
  saveAttempt(value: CreationPlanningAttemptV2): Promise<CreationPlanningAttemptV2>;
  saveBinding(value: CreationPlanningBindingV2): Promise<CreationPlanningBindingV2>;
}

/** One canonical source-sensitive identity for all original admission consumers. */
export function creationAdmissionIdentity(value: CreationAdmissionV2): unknown {
  const { schema_version: _schema, identity_digest: _identity, input_digest: _input, admitted_at: _at, intent_journal_revision: _journal, source, ...input } = value;
  return source.kind === "direct" ? { kind: "direct", ...input } : { ...input, source };
}
export function creationAdmissionAuthorization(value: CreationAdmissionV2) {
  const parent_allowance=value.parent_allowance??{schema_version:1 as const,owner_id:value.identity_digest,version:0,...value.budget};
  return { ...(value.source.kind==="stage"&&value.source.execution_policy.mode==="plan_review"&&value.source.execution_policy.approved_plan_revision===null&&!("kind" in value.request)&&value.request.pipeline_id==="asset.analysis"&&value.analysis_scope?{preplan_analysis:true as const}:{}), ...(value.source.kind === "stage" && value.source.authorization.preplan_composition ? {preplan_composition:true as const} : {}), parent_allowance, allowance_owner_digest:parent_allowance.owner_id, ...(value.source.kind === "stage" && value.source.authorization.kind === "intent" ? {grant_digest:value.source.authorization.identity_digest} : {}), input_revision: value.input_revision, approved_plan_revision: value.source.kind === "approved_plan" ? value.source.plan_revision : value.source.kind === "stage" ? value.source.authorization.approved_plan_revision : null, ...value.budget };
}

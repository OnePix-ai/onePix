import { taskHistoryQuotesSchema } from "@onepix/domain";
import { creationContextCheckpointSchema } from "./creation-context.js";
import {creationFileContextsSchema} from "./creation-file-context.js";
import { workspaceCommandSchema, workspaceReadLocatorSchema } from "./workspace.js";
import { creationOutputFeedbackSchema } from "./creation-output-feedback.js";
import { agentPublicDiagnosticV1Schema, agentPublicErrorCodeSchema } from "./planning-failure.js";
import { providerSnapshotIdSchema } from "@onepix/model-ports/provider-snapshot-id";
import { agentCapabilityCatalogSchema, agentResolvedModelPolicySchema, agentExecutionModelSelectionsSchema } from "./session.js";
import { creationResourceContextIssuesSchema } from "./creation-port.js";
import {
  templateBundleRefSchema, creationOperationDispositionSchema,
  resourceChangesPageSchema, resourceCatalogPageSchema, resourceCatalogCursorSchema, resourceScopeSchema, managedReferenceSchema,
  artifactRefSchema, taskMessageImagesSchema, assetVersionRefSchema, MAX_CREATION_ASSET_REFERENCES,
  creationArtifactRevisionRefSchema,
  creationSourceLinkViewSchema, creationDocumentSchema, productionRevisionRefSchema,
  creationStageSchema,
  executionPolicySchema,
  projectIdSchema,
  onePixErrorCodeSchema, onePixErrorRecordSchema,
  productionIdSchema, seriesEpisodeAudioGapsSchema,
  taskSessionIdSchema,
  taskStatusSchema,
  toolReferenceSchema,
} from "@onepix/domain";
import { z } from "zod";

import { portableJsonSchemaSchema } from "./json-schema.js";
import { preflightJsonValue, type JsonValue } from "./safety.js";

export const MAX_CREATION_COMMANDS = 128;

const encoder = new TextEncoder();
const revision = z.number().int().safe().nonnegative();
const identifier = z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u);
const text = (maxBytes: number) => z.string().max(maxBytes).refine(
  (value) => encoder.encode(value).byteLength <= maxBytes,
  "Text exceeds UTF-8 byte limit",
);

function jsonSnapshot(value: unknown, maxBytes: number): JsonValue {
  const parsed = preflightJsonValue(value, {
    maxArrayItems: 4096,
    maxDepth: 64,
    maxNodes: 65_536,
    maxObjectKeys: 2048,
    maxSerializedBytes: maxBytes,
    maxStringBytes: maxBytes,
  });
  if (!parsed.ok) throw new TypeError("Invalid bounded creation JSON");
  return parsed.value;
}

const toolJson = z.unknown().transform((value, context): JsonValue => {
  try {
    return jsonSnapshot(value, 256 * 1024);
  } catch {
    context.addIssue({ code: "custom", message: "Invalid bounded tool JSON" });
    return z.NEVER;
  }
});

const toolDescriptorSchema = z.object({
  tool: toolReferenceSchema,
  description: text(4096).min(1),
  input_schema: portableJsonSchemaSchema,
  schema_state: z.enum(["deferred"]).optional(),
  side_effect: z.enum(["none", "local-read", "local-write", "external-cost", "research", "compute", "auxiliary"]),
}).strict();

const observationSchema = z.object({
  operation_id: identifier,
  tool: toolReferenceSchema,
  status: z.enum(["succeeded", "failed", "running", "unknown"]),
  output: toolJson,
  disposition: creationOperationDispositionSchema.optional(),
  /** Host journal provenance; output data cannot establish when an action ran. */
  source_event: z.object({
    event_id:identifier, sequence:revision, timestamp:z.iso.datetime({offset:true}), action_sequence:revision.optional(),
    workspace_read: workspaceReadLocatorSchema.optional(),
  }).strict().optional(),
}).strict().refine(row => !row.source_event?.workspace_read ||
  row.tool.id === "workspace.read" && row.status === "succeeded" &&
  row.source_event.action_sequence !== undefined && row.source_event.action_sequence < row.source_event.sequence,
  "Workspace locator must belong to a successful read");

/** Host-observed planning failure only; it neither changes user intent nor grants another attempt. */
export const creationPlanningObservationSchema = z.object({
  type: z.literal("planning.observation"),
  operation_id: identifier,
  agent_session_id: z.string().regex(/^agt_[a-f0-9]{32}$/u),
  user_message_event_id: identifier,
  diagnostic: agentPublicDiagnosticV1Schema,
  code: agentPublicErrorCodeSchema,
  retryable: z.boolean(),
}).strict();

/** A deterministic readiness check made before the planner was dispatched. */
export const creationPlanningPreflightSchema = z.object({
  type: z.literal("planning.preflight"),
  operation_id: identifier,
  request_digest: z.string().regex(/^[a-f0-9]{64}$/u),
  user_message_event_id: identifier,
  work_id: creationDocumentSchema.options[0].shape.id,
  issues: z.array(z.object({
    code: z.enum(["declaration_required", "visual_input_required", "shot_missing", "visual_pin_missing", "visual_pin_unlocked", "visual_artifact_missing", "visual_association_missing"]),
    requirement_id: z.string().min(1).max(128).optional(),
    shot_id: z.string().min(1).max(128).optional(),
    pin_id: z.string().min(1).max(128).optional(),
  }).strict()).min(1).max(16),
}).strict();


const reviewReferenceSchema = z.object({
  id: identifier, stage: creationStageSchema, document_revision: revision,
  artifacts: z.array(creationArtifactRevisionRefSchema).max(4096),
}).strict();

/** The current recipe owner permits explicit title/text only; layout remains fixed. */
export const creationAuthoringRecipeSchema=z.object({
  schema_version:z.literal(1), policy:z.literal("caption-recipe-v1"), bundle:templateBundleRefSchema,
  layout:z.literal("video-caption"),
  parameters:z.object({
    title:z.object({type:z.literal("string"),default:text(8192).optional()}).strict().optional(),
    text:z.object({type:z.literal("string"),default:text(8192).optional()}).strict().optional(),
  }).strict(),
}).strict();
export type CreationAuthoringRecipeV1=z.infer<typeof creationAuthoringRecipeSchema>;

/** Metadata discovery is never evidence of a content read, task adoption or execution permission. */
export const creationManagedResourceDirectorySchema = z.object({
  schema_version: z.literal(1),
  scope: resourceScopeSchema,
  items: z.array(z.object({
    managed_reference: managedReferenceSchema,
    name: text(1024).min(1), summary: text(4096),
    status: z.literal("discovered"),
    ready: z.boolean(), automatic_candidate: z.boolean(),
    candidate_reason: z.enum(["eligible", "not_ready", "not_current", "explicit_selection", "automatic_context_suppressed", "not_relevant", "stage_not_applicable", "skill_shadowed"]),
    when_to_use: text(2048).optional(),
  }).strict().refine(item => item.automatic_candidate === (item.ready && item.candidate_reason === "eligible"), "Candidate readiness conflicts")
    .refine(item => {
      const skill = item.managed_reference.kind === "resource" && item.managed_reference.ref.kind === "skill";
      return (item.candidate_reason !== "skill_shadowed" || (skill && item.ready))
        && (item.when_to_use === undefined || (skill && item.automatic_candidate));
    }, "Invalid skill discovery metadata")).max(16),
  coverage: z.array(z.object({
    kind: z.enum(["media", "style", "skill", "knowledge"]),
    query: text(2048), page_size:revision.min(1).max(16), returned_count: revision.max(16),
    total_count: revision.optional(),
    next_cursor: z.union([resourceCatalogCursorSchema, text(2048)]).optional(),
    availability: z.enum(["available", "unavailable"]),
  }).strict()).max(5),
  continuation_tool: z.literal("resources.discover"),
}).strict().superRefine((value, context) => {
  if (new Set(value.coverage.map(source => source.kind)).size !== value.coverage.length) context.addIssue({code:"custom",message:"Duplicate discovery coverage"});
  if (new Set(value.items.map(item => JSON.stringify(item.managed_reference))).size !== value.items.length) context.addIssue({code:"custom",message:"Duplicate discovery reference"});
  if (value.coverage.reduce((sum, source) => sum + source.returned_count, 0) !== value.items.length) context.addIssue({code:"custom",message:"Coverage differs from returned entries"});
  if (encoder.encode(JSON.stringify(value)).byteLength > 96 * 1024) context.addIssue({code:"custom",message:"Discovery exceeds metadata byte budget"});
});
export type CreationManagedResourceDirectory = z.infer<typeof creationManagedResourceDirectorySchema>;

/** Read-only input metadata from the original retained lease; never execution authority. */
export const creationExecutionInputsSchema = z.object({
  schema_version:z.literal(1),
  provider_snapshot:z.object({id:providerSnapshotIdSchema,digest:z.string().regex(/^[a-f0-9]{64}$/u)}).strict(),
  capability_catalog:agentCapabilityCatalogSchema,
  capability_defaults:agentExecutionModelSelectionsSchema,
  resolved_model_policy:agentResolvedModelPolicySchema.optional(),
  approved_execution_request:z.object({agent_session_id:z.string().regex(/^agt_[a-f0-9]{32}$/u),plan_id:z.string().regex(/^pln_[a-f0-9]{32}$/u),plan_revision:z.number().int().nonnegative(),bundle_digest:z.string().regex(/^[a-f0-9]{64}$/u),input_digest:z.string().regex(/^[a-f0-9]{64}$/u),request:z.object({kind:z.string().min(1).max(128),input:z.record(z.string(),z.json())}).strict()}).strict().optional(),
  resource_directory:resourceCatalogPageSchema.refine(page=>page.items.length<=16,"Resource directory exceeds 16 items").optional(),
  managed_resource_directory:creationManagedResourceDirectorySchema.optional(),
  project_decisions:z.array(z.object({
    session_id:taskSessionIdSchema,sequence:revision,key:z.string().min(1).max(48),value:z.string().min(1).max(256),
  }).strict()).max(16).optional(),
  authoring_recipes:z.array(creationAuthoringRecipeSchema).max(8).optional(),
  standard_template:templateBundleRefSchema.optional(),
  standard_template_issue:z.literal("kernel_template_unavailable").optional(),
}).strict().superRefine((value,context)=>{
  if(value.standard_template && value.standard_template_issue)context.addIssue({code:"custom",message:"Template availability conflicts"});
});
export type CreationExecutionInputsV1=z.infer<typeof creationExecutionInputsSchema>;

const continuationShot = z.object({
  shot_id: z.string().min(1).max(128),
  start_frame: revision,
  duration_frames: revision,
  source_in_frame: revision,
}).strict();

export const creationTurnSchema = z.object({
  schema_version: z.literal(2),
  recovery_chat: z.literal(true).optional(),
  prior_recovery_chat:z.array(z.object({document_revision:revision,question:text(2048),answer:text(2048).optional()}).strict()).min(1).max(4).optional(),
  task_session_id: taskSessionIdSchema,
  scope: z.enum(["global", "project"]),
  project_id: projectIdSchema.optional(),
  output_feedback: creationOutputFeedbackSchema.optional(),
  planning_feedback: creationPlanningObservationSchema.extend({ document_revision: revision, stage: creationStageSchema }).strict().optional(),
  planning_preflight_feedback: creationPlanningPreflightSchema.omit({request_digest:true}).extend({ document_revision: revision, stage: creationStageSchema }).strict().optional(),
  current_stage: creationStageSchema,
  phase: z.enum(["working", "awaiting_review", "completed"]),
  execution_policy: executionPolicySchema,
  execution_selection: z.literal("agent").optional(),
  source_batch_allowed: z.literal(true).optional(),
  document: creationDocumentSchema,
  current_work_ref: productionRevisionRefSchema.extend({id:creationDocumentSchema.options[0].shape.id}).optional(),
  initial_work_kinds:z.array(z.enum(["video","asset_preparation","series"])).min(1).max(3).optional(),
  source_links:z.object({items:z.array(creationSourceLinkViewSchema).max(128),truncated:z.boolean()}).strict().optional(),
  asset_references: z.array(z.discriminatedUnion("status", [
    z.object({ version: assetVersionRefSchema, status: z.literal("listed"), name: z.string().min(1).max(256),
      kind: z.enum(["image","audio","video","document","subject","media"]) }).strict(),
    z.object({ version: assetVersionRefSchema, status: z.literal("unavailable") }).strict(),
  ])).max(MAX_CREATION_ASSET_REFERENCES).optional(),
  file_references:creationFileContextsSchema.refine(values=>values.every(value=>(value.text?.content_bytes??0)<=32768),"Conversation file excerpt exceeds 32 KiB").optional(),
  // Host projection only; decisions cannot write approvals or confirmations.
  review_state: z.object({
    pending_review: reviewReferenceSchema.optional(),
    confirmations: z.array(reviewReferenceSchema.extend({ confirmed_at: z.iso.datetime({ offset: true }) }).strict()).max(64),
  }).strict().optional(),
  context_checkpoint: creationContextCheckpointSchema.optional(),
  feedback_focus: z.object({
    frames: z.array(revision).min(1).max(128),
    shot_ids: z.array(z.string().min(1).max(128)).min(1).max(64),
    kind: z.enum(["audio", "caption", "visual", "mixed"]),
    audio_ranges: z.array(z.object({ start_frame: revision, duration_frames: z.number().int().positive() }).strict()).min(1).max(64).optional(),
  }).strict().optional(),
  series_episode_baselines: z.array(z.strictObject({
    episode_id: productionIdSchema,
    work: productionRevisionRefSchema,
    final_video: artifactRefSchema,
    audio_roles: z.array(z.enum(["music", "effect"])).max(2),
  })).max(12).optional(),
  native_outcome: z.object({
    status: z.union([taskStatusSchema, z.literal("unknown")]),
    error: onePixErrorRecordSchema.pick({code:true,retryable:true,diagnostic:true}).optional(),
    series_audio_pending: z.array(z.strictObject({
      episode_id: productionIdSchema, title: z.string().min(1).max(256), playable: z.boolean(),
      audio_gaps: seriesEpisodeAudioGapsSchema,
    })).min(1).max(12).optional(),
    series_episode_failures: z.array(z.strictObject({
      episode_id: productionIdSchema, title: z.string().min(1).max(256), code: onePixErrorCodeSchema,
    })).min(1).max(12).optional(),
    series_shared_failure: onePixErrorCodeSchema.optional(),
  }).strict().refine(value => (!value.error || ["failed", "interrupted", "cancelled"].includes(value.status)) &&
    ((!value.series_audio_pending && !value.series_episode_failures && !value.series_shared_failure) || value.status === "completed")).optional(),
  production_continuation: z.object({
    document_revision: revision,
    reuse: z.array(continuationShot.extend({
      source_work: creationArtifactRevisionRefSchema,
      source_audio: z.object({ gain: z.number().min(0).max(4), locked: z.boolean() }).strict().optional(),
    })).max(64),
    pending: z.array(continuationShot).max(64),
    next: continuationShot.optional(),
    shots: z.array(continuationShot.extend({
      status: z.enum(["ready_video", "ready_image", "missing", "placeholder", "motion_required", "hold"]),
      source_work: creationArtifactRevisionRefSchema.optional(),
    })).max(64).optional(),
    preview_prefix: z.object({
      shot_ids: z.array(z.string().min(1).max(128)).min(1).max(64),
      duration_frames: revision.min(1),
    }).strict().optional(),
    export_ready: z.boolean().optional(),
  }).strict().optional(),
  current_user_request:z.object({event_id:text(1024),sequence:revision,text:text(32_768)}).strict().optional(),
  messages: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    text: text(32_768),
    previews: z.array(artifactRefSchema).max(32),
    history_quotes: taskHistoryQuotesSchema.optional(), images: taskMessageImagesSchema.optional(),
  }).strict()).max(64),
  tools: z.array(toolDescriptorSchema).max(MAX_CREATION_COMMANDS),
  observations: z.array(observationSchema).max(64),
  execution_inputs: creationExecutionInputsSchema.optional(),
  resource_catalog: resourceChangesPageSchema,
  resource_context_issues: creationResourceContextIssuesSchema.default([]),
  remaining_active_ms: revision.optional(),
  remaining_model_calls: revision.nullable(),
  remaining_tool_calls: revision.nullable(),
}).strict().superRefine((turn, context) => {
  if (turn.source_batch_allowed && (turn.phase !== "working" || turn.execution_selection ||
      turn.recovery_chat || turn.review_state?.pending_review)) {
    context.addIssue({code:"custom",path:["source_batch_allowed"],message:"Source preparation requires an active work turn"});
  }
  if (turn.execution_selection && (turn.execution_policy.mode !== "direct" ||
      turn.document.revision < turn.execution_policy.submitted_input_revision ||
      turn.phase !== "working" || turn.recovery_chat || turn.review_state?.pending_review)) {
    context.addIssue({code:"custom",path:["execution_selection"],message:"Only the delegated input revision permits execution selection"});
  }
  if(turn.recovery_chat && (turn.tools.length > 0 || turn.remaining_tool_calls !== 0))
    context.addIssue({code:"custom",path:["tools"],message:"Recovery chat cannot dispatch tools"});
  if ((turn.scope === "project") !== (turn.project_id !== undefined)) {
    context.addIssue({ code: "custom", path: ["scope"], message: "Scope must match project identity" });
  }
  if (turn.phase === "completed" && turn.current_stage !== "final") {
    context.addIssue({ code: "custom", path: ["phase"], message: "Only final work can be completed" });
  }
  if (turn.planning_feedback && (turn.planning_feedback.user_message_event_id !== turn.current_user_request?.event_id || turn.planning_feedback.document_revision > turn.document.revision || turn.execution_policy.mode !== "plan_review" || turn.execution_policy.approved_plan_revision !== null)) {
    context.addIssue({ code: "custom", path: ["planning_feedback"], message: "Planning feedback must belong to the current original user request and existing unapproved planning work" });
  }
  const preflight=turn.planning_preflight_feedback;
  if (preflight && (preflight.user_message_event_id !== turn.current_user_request?.event_id || preflight.work_id !== turn.document.id || preflight.document_revision !== turn.document.revision || preflight.stage !== turn.current_stage || turn.execution_policy.mode !== "plan_review" || turn.execution_policy.approved_plan_revision !== null)) {
    context.addIssue({ code: "custom", path: ["planning_preflight_feedback"], message: "Planning preflight must identify the current unapproved work and user request" });
  }
  if(turn.current_work_ref&&(turn.current_work_ref.id!==turn.document.id||turn.current_work_ref.revision!==turn.document.revision))context.addIssue({code:"custom",path:["current_work_ref"],message:"Work reference must identify the current document"});
  const tools = turn.tools.map(({ tool }) => `${tool.id}@${tool.version}`);
  if (new Set(tools).size !== tools.length) {
    context.addIssue({ code: "custom", path: ["tools"], message: "Duplicate tool reference" });
  }
  if (new Set(turn.observations.map((entry) => entry.operation_id)).size !== turn.observations.length) {
    context.addIssue({ code: "custom", path: ["observations"], message: "Duplicate operation observation" });
  }
});

const decisionFields = {
  schema_version: z.literal(2),
  assistant_message: text(16_384),
};

export const MAX_SOURCE_BATCH_FILES = 8;
export const SOURCE_BATCH_FORMATS = Object.freeze({
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", mp4: "video/mp4", webm: "video/webm",
  wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", flac: "audio/flac",
});
export const sourceBatchSchema = z.object({
  schema_version: z.literal(1),
  files: z.array(workspaceReadLocatorSchema.extend({ id: identifier })).min(1).max(MAX_SOURCE_BATCH_FILES),
}).strict().superRefine(({files}, context) => {
  const locators = new Set<string>(), ids = new Set<string>();
  for (const [index, file] of files.entries()) {
    const suffix = /\.([a-z0-9]+)$/iu.exec(file.path)?.[1]?.toLowerCase();
    if (!suffix || !Object.hasOwn(SOURCE_BATCH_FORMATS, suffix))
      context.addIssue({code:"custom",path:["files", index, "path"],message:"Unsupported source media type"});
    const locator = JSON.stringify([file.root_id, file.path]);
    if (locators.has(locator) || ids.has(file.id)) {
      context.addIssue({code:"custom",path:["files",index],message:"Duplicate source locator or artifact ID"});
    }
    locators.add(locator);
    ids.add(file.id);
  }
});
export type CreationSourceBatchV1 = z.infer<typeof sourceBatchSchema>;

export const creationDecisionSchema = z.discriminatedUnion("type", [
  z.object({
    ...decisionFields,
    type: z.literal("reply"),
    rolling_summary: text(32_768),
    planning_intent: z.enum(["ready", "none"]).optional(),
  }).strict(),
  z.object({
    ...decisionFields,
    type: z.literal("command"),
    tool: toolReferenceSchema,
    input: toolJson,
    source_batch: sourceBatchSchema.optional(),
    skill_trial: z.object({schema_version:z.literal(1),trial_id:z.string().regex(/^trial_[a-zA-Z0-9_-]+$/u).max(128),example_id:identifier,check_id:identifier,input_digest:z.string().regex(/^[a-f0-9]{64}$/u)}).strict().optional(),
  }).strict().superRefine((decision, context) => {
    if (!decision.source_batch) return;
    const first = decision.source_batch.files[0];
    const input = workspaceCommandSchema.safeParse(decision.input);
    if (decision.skill_trial || decision.tool.id !== "workspace.stat" || decision.tool.version !== "1.0.0" ||
        !first || !input.success || input.data.operation !== "stat" ||
        input.data.root_id !== first.root_id || input.data.path !== first.path) {
      context.addIssue({code:"custom",path:["source_batch"],message:"A source batch must start with the exact first workspace stat"});
    }
  }),
  z.object({
    ...decisionFields,
    type: z.literal("revise_document"),
    execution_mode: z.enum(["direct", "plan_review", "interactive"]).optional(),
    document: creationDocumentSchema,
  }).strict(),
  z.object({
    ...decisionFields,
    type: z.literal("submit_review"),
    stage: creationStageSchema,
    document_revision: revision,
    artifacts: z.array(creationArtifactRevisionRefSchema).max(4096),
    summary: text(32_768),
  }).strict().superRefine((decision, context) => {
    const refs = decision.artifacts.map((ref) => JSON.stringify([ref.id, ref.revision]));
    if (new Set(refs).size !== refs.length) {
      context.addIssue({ code: "custom", path: ["artifacts"], message: "Duplicate review artifact reference" });
    }
  }),
]);

export type CreationTurnV2 = z.infer<typeof creationTurnSchema>;
export type CreationDecisionV2 = z.infer<typeof creationDecisionSchema>;

export function parseCreationTurn(value: unknown): CreationTurnV2 {
  return creationTurnSchema.parse(jsonSnapshot(value, 2 * 1024 * 1024));
}

export function parseCreationDecision(value: unknown): CreationDecisionV2 {
  return creationDecisionSchema.parse(jsonSnapshot(value, 1024 * 1024));
}

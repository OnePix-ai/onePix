import {seriesAssessmentSchema} from "@onepix/application";
import {productionAssessmentSchema} from "@onepix/domain";
import {productionWorkViewSchema} from "./production-work.js";
import { creationParentAllowanceSchema, resourceRefSchema, resourceRevisionRefSchema } from "@onepix/domain";
import { creationResearchAuthorizationSchema, creationAuthorizationSchema } from "@onepix/domain";
import {
  agentConversationDecisionSchema, agentPublicErrorSchema,
  creationActivityTurnSchema, creationCurrentWorkViewSchema, creationResourceContextIssuesSchema,
  creationViewPageCursorSchema,
  creationReviewArtifactPageCursorSchema,
  planningAttachmentSelectionSchema,
} from "@onepix/agent-contracts";
import {
  creationSourceLinkViewSchema, artifactRefSchema, previewRefSchema, creationDocumentSchema, assetViewAngleSchema,
  isoDateTimeSchema,
  creationEditSchema,
  currentTaskAgentCompositionSchema,
  creationStageSchema,
  manualTaskCreationDraftSchema,
  productionIdSchema,
  projectIdSchema,
  taskAgentCompositionSchema,
  taskConversationEventSchema,
  taskMessageImagesSchema,
  taskDisplayTitleSchema, taskHistoryQuoteSchema as historyItem,
  taskIdSchema,
  taskOutputPolicySchema,
  taskSessionIdSchema,
  taskSessionOutcomeSchema,
  taskSessionPhaseSchema,
  taskSessionRecoveryMessageSchema,
} from "@onepix/domain";
import { z } from "zod";

import { agentPlanSummarySchema } from "./agent.js";

const expectedRevisionSchema = z.number().int().safe().nonnegative();
const creationIdentifierSchema = z.string().min(1).max(128)
  .regex(/^[a-zA-Z0-9_-]+$/u);
const pageSizeSchema = z.number().int().safe().min(1).max(100);
const boundedMessageSchema = z.string().min(1).superRefine((value, context) => {
  if (
    new TextEncoder().encode(value).byteLength > 64 * 1_024 ||
    /[\u0000\u000b\u000c\u000e-\u001f\u007f]/u.test(value)
  ) {
    context.addIssue({ code: "custom", message: "Unsafe or oversized task message" });
  }
});
const boundedSearchSchema = z.string().max(256).refine(
  (value) => !/[\u0000-\u001f\u007f]/u.test(value),
);
const taskSessionAgentAttemptIdSchema = z.string().regex(/^agt_[a-f0-9]{32}$/u);

export const taskSessionOperationIdSchema = z.string()
  .regex(/^task_session_operation_[a-z0-9]{26}$/u);

export const taskSessionIpcChannels = {
  creationBudgetExpand: "task-session:creation-budget-expand",
  creationNewIntent: "task-session:creation-new-intent",

  creationPolicy: "task-session:creation-policy",
  creationContinue: "task-session:creation-continue",
  creationEdit: "task-session:creation-edit",
  creationUndo: "task-session:creation-undo",
  creationRedo: "task-session:creation-redo",
  creationConfirmReview: "task-session:creation-confirm-review",
  creationAssessment: "task-session:creation-assessment",
  creationSeriesAdoption: "task-session:creation-series-adoption",

  approve: "task-session:approve",
  cancel: "task-session:cancel",
  createAgent: "task-session:create-agent",
  createManual: "task-session:create-manual",
  delete: "task-session:delete",
  generate: "task-session:generate",
  get: "task-session:get",
  list: "task-session:list",
  reject: "task-session:reject",
  send: "task-session:send",
  subscribe: "task-session:subscribe",
  update: "task-session:update",
} as const;

export const taskSessionChannelNames = Object.freeze(
  Object.values(taskSessionIpcChannels).sort(),
);

const historyLocation = z.strictObject({
  task_session_id: taskSessionIdSchema,
  sequence: expectedRevisionSchema,
});
const historyIdentity = historyLocation.extend({
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  offset: expectedRevisionSchema.optional(),
});
export const taskSessionHistoryReferenceSchema = historyIdentity.extend({
  include_archived: z.boolean().optional(),
});
export const taskSessionHistoryReferencesSchema = z.array(taskSessionHistoryReferenceSchema).min(1).max(4)
  .refine(items => new Set(items.map(item => item.task_session_id + ":" + item.sequence)).size === items.length,
    "Choose each history message once");
const historyQuery = z.strictObject({
  mode: z.enum(["outline", "search", "context"]),
  scope: z.enum(["current", "project"]).optional(),
  query: z.string().trim().min(1).max(192).pipe(boundedSearchSchema).optional(),
  include_archived: z.boolean().optional(),
  cursor: historyLocation.optional(),
  page_size: z.number().int().min(1).max(50).optional(),
  target: historyLocation.extend({ offset: expectedRevisionSchema.optional() }).optional(),
}).refine(request => {
  if (request.mode === "context") return !!request.target && !request.cursor && !request.page_size && !request.query;
  if (request.target) return false;
  return request.mode === "search" || !request.query && request.scope !== "project";
}, "Invalid conversation history request");
const historyPage = z.strictObject({
  items: z.array(historyItem).max(50),
  next_cursor: historyLocation.optional(),
});
export type TaskSessionHistoryQueryV1 = z.infer<typeof historyQuery>;
export type TaskSessionHistoryReferenceV1 = z.infer<typeof taskSessionHistoryReferenceSchema>;
export type TaskSessionHistoryItemV1 = z.infer<typeof historyItem>;

const taskSessionWorkspaceFields = {
  display_title: taskDisplayTitleSchema,
  output_policy: taskOutputPolicySchema,
  project_id: projectIdSchema.optional(),
};

export const taskSessionCreateAgentRequestSchema = z.object({
  ...taskSessionWorkspaceFields,
  agent_composition: taskAgentCompositionSchema.optional(),
  creation_authorization: creationAuthorizationSchema.optional(),
  research_authorization: creationResearchAuthorizationSchema.optional(),
  idempotency_key: taskSessionOperationIdSchema,
  initial_message: boundedMessageSchema.optional(),
  history_references: taskSessionHistoryReferencesSchema.optional(),
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
}).strict().superRefine((request, context) => {
  if (request.history_references && (!request.initial_message ||
      request.history_references.some(ref => ref.task_session_id === request.task_session_id))) {
    context.addIssue({code: "custom", path: ["history_references"], message: "An initial message can cite prior tasks only"});
  }
  if (request.output_policy === "project" && request.project_id === undefined) {
    context.addIssue({
      code: "custom",
      message: "Project output requires a project binding",
      path: ["project_id"],
    });
  }
});

export const taskSessionCreateManualRequestSchema = z.object({
  ...taskSessionWorkspaceFields,
  creation_authorization: creationAuthorizationSchema.optional(),
  draft: manualTaskCreationDraftSchema,
  idempotency_key: taskSessionOperationIdSchema,
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
}).strict().superRefine((request, context) => {
  if (request.output_policy === "project" && request.project_id === undefined) {
    context.addIssue({
      code: "custom",
      message: "Project output requires a project binding",
      path: ["project_id"],
    });
  }
});

export const taskSessionListRequestSchema = z.object({
  history: historyQuery.optional(),
  archived: z.boolean().optional(),
  cursor: taskSessionIdSchema.optional(),
  kind: z.enum(["agent", "manual"]).optional(),
  page_size: pageSizeSchema.optional(),
  phase: taskSessionPhaseSchema.optional(),
  project_id: projectIdSchema.nullable().optional(),
  schema_version: z.literal(1),
  search: boundedSearchSchema.optional(),
}).strict().refine(request => !request.history || (
  request.project_id !== undefined && request.history.scope === "project" &&
  request.archived === undefined && !request.cursor && !request.kind && !request.phase &&
  !request.page_size && request.search === undefined
), "Choose one explicit workspace and place history filters inside history");

const textComparisonRequest = z.strictObject({
  from_revision: expectedRevisionSchema,
  to_revision: expectedRevisionSchema,
  offset: expectedRevisionSchema.optional(),
}).refine(pair => pair.from_revision !== pair.to_revision, "Select two distinct work revisions");

const textComparisonView = z.strictObject({
  ...textComparisonRequest.shape,
  next_offset: expectedRevisionSchema.optional(),
  changes: z.array(z.strictObject({
    kind: z.enum(["script", "scene", "dialogue", "intent", "action", "narration", "title", "caption"]),
    source_id: z.string().min(1),
    shot_id: z.string().min(1).optional(),
    before: z.string().nullable(),
    after: z.string().nullable(),
  })).max(32),
});

const taskSessionReadFields = z.strictObject({
  creation_text_comparison: textComparisonRequest.optional(),
  creation_shots: z.strictObject({project_id:projectIdSchema.nullable()}).optional(),
  creation_preview: z.object({ document_revision: expectedRevisionSchema, artifact: artifactRefSchema }).strict().optional(),
  artifact_preview_cursor: creationViewPageCursorSchema.optional(),
  confirmation_cursor: creationViewPageCursorSchema.optional(),
  review_artifact_cursors: z.array(creationReviewArtifactPageCursorSchema).max(100).optional(),
  conversation_after_sequence: z.number().int().safe().nonnegative().optional(),
  conversation_before_sequence: expectedRevisionSchema.optional(),
  conversation_latest: z.literal(true).optional(),
  conversation_page_size: pageSizeSchema.optional(),
  schema_version: z.literal(1),
});
const validRead = (request: z.infer<typeof taskSessionReadFields> & { history?: TaskSessionHistoryQueryV1 | undefined }) =>
  [request.conversation_after_sequence, request.conversation_before_sequence, request.conversation_latest]
    .filter(value => value !== undefined).length <= 1 &&
  [request.history, request.creation_text_comparison, request.creation_shots, request.creation_preview].filter(Boolean).length <= 1;
export const taskSessionGetRequestSchema = taskSessionReadFields.extend({
  task_session_id: taskSessionIdSchema,
  history: historyQuery.optional(),
}).refine(validRead, "Conflicting task session read options");
export const taskSessionGetByRunRequestSchema = taskSessionReadFields.omit({creation_text_comparison:true,creation_shots:true}).extend({
  task_id: taskIdSchema,
}).refine(validRead, "Conflicting task session read options");

export const taskSessionUpdateRequestSchema = z.object({
  archived: z.boolean().optional(),
  agent_composition: taskAgentCompositionSchema.optional(),
  display_title: taskDisplayTitleSchema.optional(),
  draft: manualTaskCreationDraftSchema.optional(),
  expected_revision: expectedRevisionSchema,
  idempotency_key: taskSessionOperationIdSchema,
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
  run_task_id: taskIdSchema.optional(),
}).strict().refine(
  (request) => {
    const edit = request.agent_composition !== undefined || request.display_title !== undefined ||
      request.draft !== undefined || request.run_task_id !== undefined;
    return request.archived === undefined ? edit : !edit;
  },
  "Provide either a task edit or an archive change",
);

export const taskSessionSendRequestSchema = z.object({
  expected_revision: expectedRevisionSchema,
  idempotency_key: taskSessionOperationIdSchema,
  message: boundedMessageSchema,
  images: taskMessageImagesSchema.optional(),
  history_references: taskSessionHistoryReferencesSchema.optional(),
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
  conversation_only: z.literal(true).optional(),
  recovery_control: z.object({
    original_operation_id: taskSessionOperationIdSchema,
    after_sequence: z.number().int().safe().min(-1),
    sent_at: isoDateTimeSchema.optional(),
  }).strict().optional(),
}).strict().refine(request => !request.history_references || (!request.conversation_only && !request.recovery_control),
  "History references require a creation message").refine(request => !request.conversation_only || !request.recovery_control, "task_conversation_control_conflict");

const taskSessionRevisionRequestFields = {
  expected_revision: expectedRevisionSchema,
  idempotency_key: taskSessionOperationIdSchema,
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
};

const taskSessionCreationRequestFields = {
  expected_revision: expectedRevisionSchema,
  operation_id: taskSessionOperationIdSchema,
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
};

const taskSessionCreationDocumentRequestFields = {
  ...taskSessionCreationRequestFields,
  document_revision: expectedRevisionSchema,
};

export const taskSessionCreationAssessmentRequestSchema=z.object({...taskSessionCreationDocumentRequestFields,report_id:creationIdentifierSchema,subject_digest:z.string().regex(/^[a-f0-9]{64}$/u),verdict:z.enum(["pass","fail"])}).strict();
export type TaskSessionCreationAssessmentRequestV1=z.infer<typeof taskSessionCreationAssessmentRequestSchema>;

const assessmentSubjectDigestSchema = z.string().regex(/^[a-f0-9]{64}$/u);
export const taskSessionCreationSeriesAdoptionRequestSchema = z.discriminatedUnion("action", [
  z.object({
    ...taskSessionCreationDocumentRequestFields,
    action: z.literal("request"),
    candidate_task_id: taskIdSchema,
    subject_digest: assessmentSubjectDigestSchema,
  }).strict(),
  z.object({
    ...taskSessionCreationDocumentRequestFields,
    action: z.literal("confirm"),
    proposal_id: productionIdSchema,
  }).strict(),
]);
export type TaskSessionCreationSeriesAdoptionRequestV1 = z.infer<typeof taskSessionCreationSeriesAdoptionRequestSchema>;

const seriesEpisodeAdoptionViewSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("episode"),
    parent_task_session_id: taskSessionIdSchema.optional(),
    candidate: z.object({
      task_id: taskIdSchema,
      episode_id: productionIdSchema,
      episode_title: taskDisplayTitleSchema,
      parent_task_session_id: taskSessionIdSchema,
      subject_digest: assessmentSubjectDigestSchema,
      status: z.enum(["available", "pending", "adopted"]),
      proposal_id: productionIdSchema.optional(),
    }).strict().optional(),
  }).strict(),
  z.object({
    kind: z.literal("series"),
    selection: resourceRefSchema.optional(),
    pending: z.array(z.object({
      proposal_id: productionIdSchema,
      episode_id: productionIdSchema,
      episode_title: taskDisplayTitleSchema,
      task_id: taskIdSchema,
      child_task_session_id: taskSessionIdSchema,
      submitted_at: isoDateTimeSchema,
      output_ordinal: z.number().int().safe().positive().optional(),
    }).strict()).max(256),
  }).strict(),
]);

const requestedCreationPolicySchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("direct") }).strict(),
  z.object({ mode: z.literal("plan_review") }).strict(),
  z.object({
    auto_advance_through: creationStageSchema.optional(),
    mode: z.literal("interactive"),
  }).strict(),
]);

export const taskSessionCreationBudgetExpandRequestSchema=z.object({...taskSessionCreationRequestFields,expected_allowance_version:expectedRevisionSchema,...creationAuthorizationSchema.shape.budget.shape}).strict();
export type TaskSessionCreationBudgetExpandRequestV1=z.infer<typeof taskSessionCreationBudgetExpandRequestSchema>;

export const taskSessionCreationNewIntentRequestSchema = z.object({
  ...taskSessionCreationDocumentRequestFields,
  expected_metadata_revision: expectedRevisionSchema,
  message: boundedMessageSchema,
  images: taskMessageImagesSchema.optional(),
  history_references: taskSessionHistoryReferencesSchema.optional(),
  agent_composition: currentTaskAgentCompositionSchema,
  creation_authorization: creationAuthorizationSchema,
  research_authorization: creationResearchAuthorizationSchema.optional(),
}).strict();
export type TaskSessionCreationNewIntentRequestV1 = z.infer<typeof taskSessionCreationNewIntentRequestSchema>;

export const taskSessionCreationPolicyRequestSchema = z.object({
  ...taskSessionCreationRequestFields,
  requested_policy: requestedCreationPolicySchema,
}).strict();

export const taskSessionCreationContinueRequestSchema = z.object({
  ...taskSessionCreationDocumentRequestFields,
  check_image_task_id: taskIdSchema.optional(),
}).strict();

export const taskSessionCreationEditRequestSchema = z.object({
  ...taskSessionCreationDocumentRequestFields,
  edit: creationEditSchema,
}).strict().superRefine((request, context) => {
  if (request.edit.expected_revision !== request.document_revision) {
    context.addIssue({
      code: "custom",
      message: "Creation edit revision must match the document revision",
      path: ["edit", "expected_revision"],
    });
  }
});

export const taskSessionCreationUndoRequestSchema = z.object({
  ...taskSessionCreationDocumentRequestFields,
}).strict();

export const taskSessionCreationRedoRequestSchema = z.object({
  ...taskSessionCreationDocumentRequestFields,
}).strict();

export const taskSessionCreationConfirmReviewRequestSchema = z.object({
  ...taskSessionCreationDocumentRequestFields,
  review_id: creationIdentifierSchema,
  stage: creationStageSchema,
}).strict();

export const taskSessionGenerateRequestSchema = z.object({
  ...taskSessionRevisionRequestFields,
}).strict();

export const taskSessionGenerateHostRequestSchema = taskSessionGenerateRequestSchema.extend({
  host_selection: planningAttachmentSelectionSchema,
}).strict().superRefine((request, context) => {
  const original = request.host_selection.host_request;
  if (
    original.kind !== "task_session_generate" ||
    original.generate.task_session_id !== request.task_session_id ||
    original.generate.idempotency_key !== request.idempotency_key ||
    original.generate.expected_revision !== request.expected_revision
  ) {
    context.addIssue({ code: "custom", message: "Original generate identity mismatch" });
  }
});

export const taskSessionApproveRequestSchema = z.object({
  ...taskSessionRevisionRequestFields,
}).strict();

export const taskSessionRejectRequestSchema = z.object({
  ...taskSessionRevisionRequestFields,
  reason: z.string().trim().min(1).max(1_024),
}).strict();

export const taskSessionCancelRequestSchema = z.object({
  ...taskSessionRevisionRequestFields,
  // A conversation-only stop uses the original message idempotency key.
  conversation_only: z.literal(true).optional(),
  queued_message_id: taskSessionOperationIdSchema.optional(),
}).strict().refine(request => !request.conversation_only || !request.queued_message_id, "task_conversation_cancel_conflict");

export const taskSessionDeleteRequestSchema = z.object({
  expected_revision: expectedRevisionSchema,
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
}).strict();

export const taskSessionSubscribeRequestSchema = z.object({
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
}).strict();

const taskSessionActivityTurnSchema = creationActivityTurnSchema.extend({superseded_by_run: z.literal(true).optional()});

export const taskSessionRunSummarySchema = z.object({
  artifact_available: z.boolean(),
  ordinal: z.number().int().safe().positive(),
  selected: z.boolean(),
  status: z.enum(["queued", "running", "awaiting_review", "completed", "failed", "cancelled"]),
  task_id: taskIdSchema,
  updated_at: isoDateTimeSchema,
}).strict();

const taskSessionSummaryFields = z.object({
  archived_at: isoDateTimeSchema.optional(),
  can_archive: z.boolean().optional(),
  activity_turn: taskSessionActivityTurnSchema.optional(),
  created_at: isoDateTimeSchema,
  display_title: taskDisplayTitleSchema,
  kind: z.enum(["agent", "manual"]),
  last_outcome: taskSessionOutcomeSchema.optional(),
  latest_run: taskSessionRunSummarySchema.optional(),
  output_policy: taskOutputPolicySchema,
  parent_task_session_id: taskSessionIdSchema.optional(),
  persistence_warning: z.boolean().optional(),
  phase: taskSessionPhaseSchema,
  project_id: projectIdSchema.optional(),
  revision: expectedRevisionSchema,
  run_count: z.number().int().safe().nonnegative(),
  schema_version: z.literal(1),
  series_child: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("episode"),
      series_id: productionIdSchema,
      node_id: productionIdSchema,
      parent_run_ordinal: z.number().int().min(1).max(256),
    }).strict(),
    z.object({kind: z.literal("shared-assets")}).strict(),
  ]).optional(),
  task_session_id: taskSessionIdSchema,
  updated_at: isoDateTimeSchema,
}).strict();

export const taskSessionSummaryViewSchema = taskSessionSummaryFields.extend({
  latest_episode: taskSessionSummaryFields.optional(),
}).superRefine((summary, context) => {
  const latest = summary.latest_episode;
  if (!latest) return;
  const original = summary.series_child;
  const current = latest.series_child;
  if (original?.kind !== "episode" || current?.kind !== "episode" || !summary.parent_task_session_id || !summary.project_id ||
      latest.parent_task_session_id !== summary.parent_task_session_id || latest.project_id !== summary.project_id ||
      latest.task_session_id === summary.task_session_id || current.series_id !== original.series_id || current.node_id !== original.node_id ||
      current.parent_run_ordinal <= original.parent_run_ordinal) {
    context.addIssue({code: "custom", message: "Latest episode ownership mismatch", path: ["latest_episode"]});
  }
});

export const taskSessionDetailViewSchema = z.object({
  history: historyPage.optional(),
  conversation_previous_cursor: expectedRevisionSchema.optional(),
  archived_at: isoDateTimeSchema.optional(),
  parent_task_session_id: taskSessionIdSchema.optional(),
  activity_turn: taskSessionActivityTurnSchema.optional(),
  agent_attempt_ids: z.array(taskSessionAgentAttemptIdSchema).max(128),
  agent_composition: taskAgentCompositionSchema.optional(),
  conversation: z.array(taskConversationEventSchema).max(500),
  recovery_messages: z.array(taskSessionRecoveryMessageSchema).max(128).optional(),
  conversation_next_cursor: z.number().int().safe().nonnegative().optional(),
  created_at: isoDateTimeSchema,
  creation: creationCurrentWorkViewSchema.optional(),
  creation_readiness:z.object({schema_version:z.literal(1),status:z.enum(["ready","resource_preparation_pending"]),issues:creationResourceContextIssuesSchema}).strict().optional(),
  /** Edited settings require the existing new-intent admission path; this grants no execution authority. */
  creation_intent_required: z.boolean().optional(),
  creation_intent_blocked: z.literal("reconciliation_required").optional(),
  creation_conversation_only_available: z.literal(true).optional(),
  creation_image_outcome: z.object({
    schema_version: z.literal(1),
    code: z.literal("IMAGE_RESULT_UNCONFIRMED"),
    task_id: taskIdSchema,
    asset: z.object({name:z.string().min(1).max(256),angle:assetViewAngleSchema}).strict().optional(),
  }).strict().optional(),
  creation_parent_allowance:creationParentAllowanceSchema.optional(),
  creation_budget: creationAuthorizationSchema.shape.budget.optional(),
  creation_capabilities: creationAuthorizationSchema.shape.capabilities.optional(),
  creation_analysis: creationAuthorizationSchema.shape.analysis,
  creation_assets: creationAuthorizationSchema.shape.assets,
  creation_document: creationDocumentSchema.optional(),
  creation_seams: z.array(z.strictObject({
    from:z.string(),to:z.string(),frame:z.number().int().nonnegative(),
    start_seconds:z.number().nonnegative(),end_seconds:z.number().positive(),
  })).optional(),
  creation_production:productionWorkViewSchema.optional(),
  creation_series_assessment:z.object({current:z.boolean(),assessment:seriesAssessmentSchema}).strict().optional(),
  creation_series_queue:z.array(z.strictObject({
    operation_id:taskSessionOperationIdSchema, user_event_id:creationIdentifierSchema,
    status:z.enum(["queued","failed","cancelled"]), message:boundedMessageSchema,
    images:taskMessageImagesSchema.optional(), timestamp:isoDateTimeSchema,
  })).optional(),
  creation_assessment:z.object({current:z.boolean(),subject_digest:z.string().regex(/^[a-f0-9]{64}$/u),assessment:productionAssessmentSchema}).strict().optional(),
  creation_history:z.object({schema_version:z.literal(1),status:z.enum(["read-only","unavailable"]),resume_allowed:z.literal(false),title:z.string().optional(),artifacts:z.array(z.object({id:z.string(),revision:z.number().int().nonnegative(),kind:z.string()}).strict()).optional()}).strict().optional(),
  creation_source_links:z.array(creationSourceLinkViewSchema).max(128).optional(),
  creation_source_links_truncated:z.boolean().optional(),
  creation_style_provenance:z.object({ref:resourceRevisionRefSchema.refine(ref=>ref.kind==="style"),source:z.enum(["explicit","default","product_fallback"]),automatic_context_suppressed:z.boolean()}).strict().optional(),
  creation_preview: previewRefSchema.optional(),
  creation_text_comparison: textComparisonView.optional(),
  creation_shots: z.strictObject({
    document_revision: expectedRevisionSchema,
    items: z.array(z.strictObject({shot_id:z.string().min(1),intent:z.string()})),
  }).optional(),
  current_agent_attempt_id: taskSessionAgentAttemptIdSchema.optional(),
  display_title: taskDisplayTitleSchema,
  kind: z.enum(["agent", "manual"]),
  last_outcome: taskSessionOutcomeSchema.optional(),
  manual_draft: manualTaskCreationDraftSchema.optional(),
  /** Workspace containing the output folder when the owner is known. */
  output_owner_scope: taskOutputPolicySchema.optional(),
  output_owner_task_id: taskIdSchema.optional(),
  output_policy: taskOutputPolicySchema,
  persistence_warning: z.boolean().optional(),
  phase: taskSessionPhaseSchema,
  plan: agentPlanSummarySchema.optional(),
  creation_planning_ready: z.object({
    reply_sequence: expectedRevisionSchema,
    user_event_id: creationIdentifierSchema,
    request: taskSessionGenerateRequestSchema
  }).strict().nullable().optional(),
  creation_planning_retry: z.object({
    sequence: expectedRevisionSchema,
    request: taskSessionGenerateRequestSchema,
  }).strict().optional(),
  planning_request: taskSessionGenerateRequestSchema.optional(),
  planning_status: z.enum(["running","recovery_required"]).optional(),
  creation_model_retry_available: z.literal(true).optional(),
  creation_model_unknown_stopped: z.literal(true).optional(),
  creation_resume_available: z.literal(true).optional(),
  creation_composition_resume_available: z.literal(true).optional(),
  creation_local_edit_available: z.literal(true).optional(),
  planning_failure: z.object({schema_version:z.literal(1),agent_session_id:taskSessionAgentAttemptIdSchema,original_request:taskSessionGenerateRequestSchema,error:agentPublicErrorSchema}).strict().optional(),
  project_id: projectIdSchema.optional(),
  revision: expectedRevisionSchema,
  runs: z.array(taskSessionRunSummarySchema).max(256),
  schema_version: z.literal(1),
  series_episode_adoption: seriesEpisodeAdoptionViewSchema.optional(),
  series_iteration: z.object({episodes:z.array(z.object({
    episode_id:productionIdSchema, task_session_id:taskSessionIdSchema, task_id:taskIdSchema, document_revision:expectedRevisionSchema,
  }).strict()).max(12)}).strict().optional(),
  series_episode_versions: z.array(z.object({task_session_id: taskSessionIdSchema}).strict()).max(256).optional(),
  task_session_id: taskSessionIdSchema,
  updated_at: isoDateTimeSchema,
}).strict().superRefine((detail, context) => {
  const ready = detail.creation_planning_ready?.request;
  if (ready && (ready.task_session_id !== detail.task_session_id || ready.expected_revision !== detail.revision || detail.plan || detail.planning_request)) {
    context.addIssue({code:"custom",message:"Planning readiness ownership mismatch",path:["creation_planning_ready"]});
  }
  const retry=detail.creation_planning_retry?.request;
  if(retry&&(retry.task_session_id!==detail.task_session_id||retry.expected_revision!==detail.revision||detail.plan||detail.planning_request||ready)){
    context.addIssue({code:"custom",message:"Planning retry ownership mismatch",path:["creation_planning_retry"]});
  }
  if(detail.planning_request&&(detail.planning_request.task_session_id!==detail.task_session_id||detail.phase!=="planning"))context.addIssue({code:"custom",message:"Planning claim ownership mismatch",path:["planning_request"]});
  if(detail.planning_status&&!detail.planning_request)context.addIssue({code:"custom",message:"Planning status requires original claim",path:["planning_status"]});
  if(detail.planning_failure&&(detail.planning_failure.original_request.task_session_id!==detail.task_session_id||!detail.agent_attempt_ids.includes(detail.planning_failure.agent_session_id)))context.addIssue({code:"custom",message:"Planning failure ownership mismatch",path:["planning_failure"]});
  const imageOutcome = detail.creation_image_outcome;
  if(imageOutcome&&!detail.runs.some(run=>run.task_id===imageOutcome.task_id&&run.status==="failed"))context.addIssue({code:"custom",message:"Image outcome requires the failed run",path:["creation_image_outcome"]});
  if (detail.series_episode_versions?.length) {
    const versions = new Set(detail.series_episode_versions.map(version => version.task_session_id));
    if (versions.size !== detail.series_episode_versions.length || !versions.has(detail.task_session_id)) {
      context.addIssue({code:"custom", message:"Series episode version ownership mismatch", path:["series_episode_versions"]});
    }
  }
  if (
    detail.creation !== undefined &&
    detail.creation.task_session_id !== detail.task_session_id
  ) {
    context.addIssue({
      code: "custom",
      message: "Creation view ownership mismatch",
      path: ["creation", "task_session_id"],
    });
  }
});

export const taskSessionPageViewSchema = z.object({
  history: historyPage.optional(),
  items: z.array(taskSessionSummaryViewSchema).max(100),
  next_cursor: taskSessionIdSchema.optional(),
  schema_version: z.literal(1),
}).strict();

export const taskSessionDeleteResultSchema = z.object({
  removed: z.literal(true),
  task_session_id: taskSessionIdSchema,
}).strict();

export const taskSessionDetailSubscriptionEventSchema = z.object({
  detail: taskSessionDetailViewSchema,
  schema_version: z.literal(1),
  sequence: z.number().int().safe().nonnegative(),
  task_session_id: taskSessionIdSchema,
  timestamp: isoDateTimeSchema,
}).strict().superRefine((event, context) => {
  if (event.detail.task_session_id !== event.task_session_id) {
    context.addIssue({
      code: "custom",
      message: "Task session event ownership mismatch",
      path: ["detail", "task_session_id"],
    });
  }
});

export const taskSessionReplyDeltaSubscriptionEventSchema = z.object({
  delta_sequence: z.number().int().safe().nonnegative(),
  operation_id: taskSessionOperationIdSchema,
  schema_version: z.literal(1),
  sequence: z.number().int().safe().nonnegative(),
  task_session_id: taskSessionIdSchema,
  text: agentConversationDecisionSchema.shape.assistant_message,
  timestamp: isoDateTimeSchema,
  turn_sequence: z.number().int().safe().nonnegative(),
  type: z.literal("reply.delta"),
}).strict();

// Display-only progress. This event never replaces a task revision or grants
// permission to start the next operation.
const taskSessionProgressSchema = z.object({
  schema_version: z.literal(1),
  sequence: z.number().int().safe().nonnegative(),
  task_session_id: taskSessionIdSchema,
  timestamp: isoDateTimeSchema,
  progress: taskConversationEventSchema,
}).strict().refine(({progress,task_session_id}) =>
  progress.task_session_id === task_session_id && !!progress.creation &&
  (progress.payload.type === "creation.stage" ||
    (progress.payload.type === "assistant.reply" && progress.payload.decision === "continue" &&
      progress.payload.rolling_summary === progress.payload.message && progress.payload.previews === undefined)),
  "Expected a process receipt owned by this task session");

export const taskSessionSubscriptionEventSchema = z.union([
  taskSessionDetailSubscriptionEventSchema,
  taskSessionReplyDeltaSubscriptionEventSchema,
  taskSessionProgressSchema,
]);

export const taskSessionActivityEventSchema = z.object({
  activity_turn: taskSessionActivityTurnSchema.optional(),
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
  project_id: projectIdSchema.optional(),
  kind: taskSessionSummaryFields.shape.kind,
  phase: taskSessionPhaseSchema,
  latest_run: taskSessionRunSummarySchema.pick({ task_id: true, status: true }).optional(),
  last_outcome: taskSessionOutcomeSchema.optional(),
  revision: expectedRevisionSchema,
  updated_at: isoDateTimeSchema,
  timestamp: isoDateTimeSchema,
  abnormal: z.literal(true).optional(),
}).strict();

export { projectTaskSessionActivity } from "./task-session-activity.js";

export const taskSessionDesktopErrorSchema = z.object({
  code: z.enum([
    "cancelled",
    "conflict",
    "denied",
    "internal_error",
    "invalid_request",
    "not_found",
    "storage_error",
    "unavailable",
    "untrusted_sender",
  ]),
  retryable: z.boolean(),
}).strict();

export type TaskSessionIpcChannel =
  (typeof taskSessionIpcChannels)[keyof typeof taskSessionIpcChannels];
export type TaskSessionCreateAgentRequestV1 = z.infer<
  typeof taskSessionCreateAgentRequestSchema
>;
export type TaskSessionCreateManualRequestV1 = z.infer<
  typeof taskSessionCreateManualRequestSchema
>;
export type TaskSessionListRequestV1 = z.infer<typeof taskSessionListRequestSchema>;
export type TaskSessionGetRequestV1 = z.infer<typeof taskSessionGetRequestSchema>;
export type TaskSessionUpdateRequestV1 = z.infer<typeof taskSessionUpdateRequestSchema>;
export type TaskSessionCreationPolicyRequestV1 = z.infer<
  typeof taskSessionCreationPolicyRequestSchema
>;
export type TaskSessionCreationContinueRequestV1 = z.infer<
  typeof taskSessionCreationContinueRequestSchema
>;
export type TaskSessionCreationEditRequestV1 = z.infer<
  typeof taskSessionCreationEditRequestSchema
>;
export type TaskSessionCreationUndoRequestV1 = z.infer<
  typeof taskSessionCreationUndoRequestSchema
>;
export type TaskSessionCreationRedoRequestV1 = z.infer<
  typeof taskSessionCreationRedoRequestSchema
>;
export type TaskSessionCreationConfirmReviewRequestV1 = z.infer<
  typeof taskSessionCreationConfirmReviewRequestSchema
>;
export type TaskSessionSendRequestV1 = z.infer<typeof taskSessionSendRequestSchema>;
export type TaskSessionGenerateRequestV1 = z.infer<typeof taskSessionGenerateRequestSchema>;
export type TaskSessionGenerateHostRequestV1 = z.infer<typeof taskSessionGenerateHostRequestSchema>;
export type TaskSessionApproveRequestV1 = z.infer<typeof taskSessionApproveRequestSchema>;
export type TaskSessionRejectRequestV1 = z.infer<typeof taskSessionRejectRequestSchema>;
export type TaskSessionCancelRequestV1 = z.infer<typeof taskSessionCancelRequestSchema>;
export type TaskSessionDeleteRequestV1 = z.infer<typeof taskSessionDeleteRequestSchema>;
export type TaskSessionSubscribeRequestV1 = z.infer<typeof taskSessionSubscribeRequestSchema>;
export type TaskSessionSummaryViewV1 = z.infer<typeof taskSessionSummaryViewSchema>;
export type TaskSessionRunSummaryV1 = z.infer<typeof taskSessionRunSummarySchema>;
export type TaskSessionDetailViewV1 = z.infer<typeof taskSessionDetailViewSchema>;
export type TaskSessionPageViewV1 = z.infer<typeof taskSessionPageViewSchema>;
export type TaskSessionDeleteResultV1 = z.infer<typeof taskSessionDeleteResultSchema>;
export type TaskSessionSubscriptionEventV1 = z.infer<
  typeof taskSessionSubscriptionEventSchema
>;
export type TaskSessionActivityEventV1 = z.infer<typeof taskSessionActivityEventSchema>;
export type TaskSessionReplyDeltaSubscriptionEventV1 = z.infer<
  typeof taskSessionReplyDeltaSubscriptionEventSchema
>;
export type TaskSessionDesktopErrorV1 = z.infer<typeof taskSessionDesktopErrorSchema>;

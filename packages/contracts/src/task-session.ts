import {
  agentConversationDecisionSchema,
} from "@onepix/agent-contracts";
import {
  isoDateTimeSchema,
  manualTaskCreationDraftSchema,
  projectIdSchema,
  taskAgentCompositionSchema,
  taskConversationEventSchema,
  taskDisplayTitleSchema,
  taskIdSchema,
  taskOutputPolicySchema,
  taskSessionIdSchema,
  taskSessionOutcomeSchema,
  taskSessionPhaseSchema,
} from "@onepix/domain";
import { z } from "zod";

import { agentPlanSummarySchema } from "./agent.js";

const expectedRevisionSchema = z.number().int().safe().nonnegative();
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

const taskSessionWorkspaceFields = {
  display_title: taskDisplayTitleSchema,
  output_policy: taskOutputPolicySchema,
  project_id: projectIdSchema.optional(),
};

export const taskSessionCreateAgentRequestSchema = z.object({
  ...taskSessionWorkspaceFields,
  agent_composition: taskAgentCompositionSchema.optional(),
  idempotency_key: taskSessionOperationIdSchema,
  initial_message: boundedMessageSchema.optional(),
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

export const taskSessionCreateManualRequestSchema = z.object({
  ...taskSessionWorkspaceFields,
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
  cursor: taskSessionIdSchema.optional(),
  kind: z.enum(["agent", "manual"]).optional(),
  page_size: pageSizeSchema.optional(),
  phase: taskSessionPhaseSchema.optional(),
  project_id: projectIdSchema.nullable().optional(),
  schema_version: z.literal(1),
  search: boundedSearchSchema.optional(),
}).strict();

export const taskSessionGetRequestSchema = z.object({
  conversation_after_sequence: z.number().int().safe().nonnegative().optional(),
  conversation_page_size: pageSizeSchema.optional(),
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
}).strict();

export const taskSessionUpdateRequestSchema = z.object({
  agent_composition: taskAgentCompositionSchema.optional(),
  display_title: taskDisplayTitleSchema.optional(),
  draft: manualTaskCreationDraftSchema.optional(),
  expected_revision: expectedRevisionSchema,
  idempotency_key: taskSessionOperationIdSchema,
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
  run_task_id: taskIdSchema.optional(),
}).strict().refine(
  (request) => request.agent_composition !== undefined ||
    request.display_title !== undefined || request.draft !== undefined ||
    request.run_task_id !== undefined,
  "Task session update requires a replacement field",
);

export const taskSessionSendRequestSchema = z.object({
  expected_revision: expectedRevisionSchema,
  idempotency_key: taskSessionOperationIdSchema,
  message: boundedMessageSchema,
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
}).strict();

const taskSessionRevisionRequestFields = {
  expected_revision: expectedRevisionSchema,
  idempotency_key: taskSessionOperationIdSchema,
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
};

export const taskSessionGenerateRequestSchema = z.object({
  ...taskSessionRevisionRequestFields,
}).strict();

export const taskSessionApproveRequestSchema = z.object({
  ...taskSessionRevisionRequestFields,
}).strict();

export const taskSessionRejectRequestSchema = z.object({
  ...taskSessionRevisionRequestFields,
  reason: z.string().trim().min(1).max(1_024),
}).strict();

export const taskSessionCancelRequestSchema = z.object({
  ...taskSessionRevisionRequestFields,
}).strict();

export const taskSessionDeleteRequestSchema = z.object({
  expected_revision: expectedRevisionSchema,
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
}).strict();

export const taskSessionSubscribeRequestSchema = z.object({
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
}).strict();

export const taskSessionRunSummarySchema = z.object({
  artifact_available: z.boolean(),
  ordinal: z.number().int().safe().positive(),
  selected: z.boolean(),
  status: z.enum(["queued", "running", "completed", "failed", "cancelled"]),
  task_id: taskIdSchema,
  updated_at: isoDateTimeSchema,
}).strict();

export const taskSessionSummaryViewSchema = z.object({
  created_at: isoDateTimeSchema,
  display_title: taskDisplayTitleSchema,
  kind: z.enum(["agent", "manual"]),
  last_outcome: taskSessionOutcomeSchema.optional(),
  latest_run: taskSessionRunSummarySchema.optional(),
  output_policy: taskOutputPolicySchema,
  persistence_warning: z.boolean().optional(),
  phase: taskSessionPhaseSchema,
  project_id: projectIdSchema.optional(),
  revision: expectedRevisionSchema,
  run_count: z.number().int().safe().nonnegative(),
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
  updated_at: isoDateTimeSchema,
}).strict();

export const taskSessionDetailViewSchema = z.object({
  agent_attempt_ids: z.array(taskSessionAgentAttemptIdSchema).max(128),
  agent_composition: taskAgentCompositionSchema.optional(),
  conversation: z.array(taskConversationEventSchema).max(500),
  conversation_next_cursor: z.number().int().safe().nonnegative().optional(),
  created_at: isoDateTimeSchema,
  current_agent_attempt_id: taskSessionAgentAttemptIdSchema.optional(),
  display_title: taskDisplayTitleSchema,
  kind: z.enum(["agent", "manual"]),
  last_outcome: taskSessionOutcomeSchema.optional(),
  manual_draft: manualTaskCreationDraftSchema.optional(),
  output_policy: taskOutputPolicySchema,
  persistence_warning: z.boolean().optional(),
  phase: taskSessionPhaseSchema,
  plan: agentPlanSummarySchema.optional(),
  project_id: projectIdSchema.optional(),
  revision: expectedRevisionSchema,
  runs: z.array(taskSessionRunSummarySchema).max(256),
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
  updated_at: isoDateTimeSchema,
}).strict().superRefine((detail, context) => {
  if (detail.kind === "manual" && detail.agent_composition !== undefined) {
    context.addIssue({
      code: "custom",
      message: "Manual task cannot expose Agent composition",
      path: ["agent_composition"],
    });
  }
});

export const taskSessionPageViewSchema = z.object({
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

export const taskSessionSubscriptionEventSchema = z.union([
  taskSessionDetailSubscriptionEventSchema,
  taskSessionReplyDeltaSubscriptionEventSchema,
]);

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
export type TaskSessionSendRequestV1 = z.infer<typeof taskSessionSendRequestSchema>;
export type TaskSessionGenerateRequestV1 = z.infer<typeof taskSessionGenerateRequestSchema>;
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
export type TaskSessionReplyDeltaSubscriptionEventV1 = z.infer<
  typeof taskSessionReplyDeltaSubscriptionEventSchema
>;
export type TaskSessionDesktopErrorV1 = z.infer<typeof taskSessionDesktopErrorSchema>;

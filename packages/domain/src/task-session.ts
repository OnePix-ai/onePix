import { z } from "zod";
import {taskAgentFileReferenceSchema,taskMessageImagesSchema} from "./task-file-reference.js";
import {creationProcessSummarySchema, creationTimingSchema, historyReadFailureSchema} from "./creation-process-summary.js";
import { conversationModelRateLimitSchema } from "./model-rate-limit.js";
import { workspaceFailureCodeSchema } from "./workspace-failure.js";
import { creationConversationInterruptionSchema } from "./creation-interruption.js";
import { collaborationProgressSchema } from "./collaboration-progress.js";
import { resourceActivityPayloadSchema } from "./resource-activity.js";
import { creationStageSchema } from "./creation-policy.js";
import { artifactRefSchema } from "./media-ref.js";
import { resourceRevisionRefSchema, sameResourceRevision } from "./resources.js";
import { styleSelectionSchema, styleSelectionReferences } from "./style-assets.js";

import {
  isoDateTimeSchema,
  providerProfileIdSchema,
  taskIdSchema,
} from "./ids.js";
import { onePixErrorCodeSchema } from "./errors.js";
import {
  projectIdSchema,
  taskDisplayTitleSchema,
  taskOutputPolicySchema,
} from "./project-workspace.js";
import { manualTaskCreationDraftSchema } from "./task-creation-draft.js";
import { skillReferenceSchema } from "./pipeline.js";

const MAX_CONVERSATION_TEXT_BYTES = 64 * 1_024;
const MAX_AGENT_SESSIONS = 128;
const MAX_RUNS = 256;

const textEncoder = new TextEncoder();

const taskAgentDocumentSchema = z.object({
  display_label: z.string().min(1).refine(
    (value) => textEncoder.encode(value).byteLength <= 192,
    "Document labels must not exceed 192 UTF-8 bytes",
  ).refine(
    (value) => !/[\\/\u0000\u000b\u000c\u000e-\u001f\u007f]/u.test(value),
    "Document labels must not contain paths or control characters",
  ),
  document_id: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
}).strict();

const taskAgentModelIdSchema = z.string().min(1).max(128).refine(
  (value) => !/[\p{Cc}\p{Cf}]/u.test(value) &&
    !/[a-z]:[\\/]/iu.test(value) &&
    !/(?:^|\s)\/(?!\/)/u.test(value),
  "Agent model ID is unsafe",
);
const taskAgentProviderIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u);
const taskAgentWorkflowIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,127}$/u);
const taskAgentExactModelSelectionSchema = z.object({
  model_id: taskAgentModelIdSchema,
  profile_id: providerProfileIdSchema,
  provider_id: taskAgentProviderIdSchema,
  workflow_id: taskAgentWorkflowIdSchema.optional(),
}).strict();
const executionCapabilities = [
  "image",
  "speech",
  "text",
  "transcription",
  "video",
  "vision",
] as const;
const taskAgentExecutionModelsV1Schema = z.object(
  Object.fromEntries(executionCapabilities.map((capability) => [
    capability,
    taskAgentExactModelSelectionSchema.optional(),
  ])) as Record<(typeof executionCapabilities)[number], z.ZodOptional<typeof taskAgentExactModelSelectionSchema>>,
).strict();
const taskAgentExecutionModelsV2Schema = z.object(
  Object.fromEntries(executionCapabilities.map((capability) => [
    capability,
    taskAgentExactModelSelectionSchema.nullable().optional(),
  ])) as Record<(typeof executionCapabilities)[number], z.ZodOptional<z.ZodNullable<typeof taskAgentExactModelSelectionSchema>>>,
).strict();
const taskReasoningModeSchema = z.enum(["auto", "fast", "deep"]);
const taskAgentModelOverridesSchema = z.discriminatedUnion("schema_version", [
  z.object({
    execution: taskAgentExecutionModelsV1Schema.optional(),
    planning: taskAgentExactModelSelectionSchema.optional(),
    reasoning_mode: taskReasoningModeSchema.optional(),
    schema_version: z.literal(1),
  }).strict(),
  z.object({
    execution: taskAgentExecutionModelsV2Schema.optional(),
    planning: taskAgentExactModelSelectionSchema.nullable().optional(),
    reasoning_mode: taskReasoningModeSchema.optional(),
    schema_version: z.literal(2),
  }).strict(),
]);

const preservedTaskAgentCompositionSchema = z.object({
  context_documents: z.array(taskAgentDocumentSchema).max(32),
  model_overrides: taskAgentModelOverridesSchema.optional(),
  selected_skills: z.array(skillReferenceSchema).max(64),
}).strict().superRefine((composition, context) => {
  const documentIds = new Set<string>();
  for (const [index, document] of composition.context_documents.entries()) {
    if (documentIds.has(document.document_id)) {
      context.addIssue({
        code: "custom",
        message: "Agent context documents must be unique",
        path: ["context_documents", index, "document_id"],
      });
    }
    documentIds.add(document.document_id);
  }
  const skillIds = new Set<string>();
  for (const [index, skill] of composition.selected_skills.entries()) {
    const identity = `${skill.id}@${skill.version}`;
    if (skillIds.has(identity)) {
      context.addIssue({
        code: "custom",
        message: "Agent Skills must be unique",
        path: ["selected_skills", index],
      });
    }
    skillIds.add(identity);
  }
});

const preservedTaskSourceSelectionsV2Schema = z.object({
  knowledge: z.array(resourceRevisionRefSchema.extend({ kind: z.literal("knowledge") }).strict()).max(32),
  skills: z.array(resourceRevisionRefSchema.extend({ kind: z.literal("skill") }).strict()).max(64),
  styles: z.array(resourceRevisionRefSchema.extend({ kind: z.literal("style") }).strict()).max(1).optional(),
}).strict().superRefine((value, context) => {
  for (const key of ["knowledge", "skills", "styles"] as const) {
    const refs = value[key] ?? [];
    refs.forEach((ref, index) => {
      if (refs.slice(0, index).some(previous => sameResourceRevision(previous, ref))) context.addIssue({code:"custom", path:[key,index], message:"Duplicate exact source selection"});
    });
  }
});
export const taskSourceSelectionsSchema = z.object({
  knowledge: z.array(resourceRevisionRefSchema.extend({ kind: z.literal("knowledge") }).strict()).max(32),
  context_attachments: z.array(resourceRevisionRefSchema.extend({kind:z.literal("knowledge")}).strict()).max(32).optional(),
  skills: z.array(resourceRevisionRefSchema.extend({ kind: z.literal("skill") }).strict()).max(64),
  style: styleSelectionSchema.optional(),
}).strict().superRefine((value, context) => {
  for (const role of ["title_font_pin", "subtitle_font_pin"] as const) {
    if (value.style?.[role]) context.addIssue({ code: "custom", path: ["style", role], message: "Task font pins belong to the adopted work" });
  }
  for (const key of ["knowledge", "skills"] as const) value[key].forEach((ref, index) => {
    if (value[key].slice(0, index).some(previous => sameResourceRevision(previous, ref))) context.addIssue({ code: "custom", path: [key, index], message: "Duplicate exact source selection" });
  });
  value.context_attachments?.forEach((ref,index)=>{
    if(!value.knowledge.some(item=>sameResourceRevision(item,ref))||value.context_attachments!.slice(0,index).some(item=>sameResourceRevision(item,ref)))context.addIssue({code:"custom",path:["context_attachments",index],message:"Context attachments must be an exact unique subset of knowledge sources"});
  });
});
export const sessionPermissionSchema = z.enum(["read-only", "workspace-write", "auto", "full-access"]);
export type SessionPermission = z.infer<typeof sessionPermissionSchema>;
export const currentTaskAgentCompositionSchema = z.object({
  permission_mode: sessionPermissionSchema.optional(),
  execution_selection: z.literal("agent").optional(),
  schema_version: z.literal(3),
  source_selections: taskSourceSelectionsSchema,
  file_references: z.array(taskAgentFileReferenceSchema).max(16).refine(refs=>new Set(refs.map(ref=>ref.id)).size===refs.length,"Duplicate file references").optional(),
  model_overrides: taskAgentModelOverridesSchema.optional(),
}).strict();
/** Old selections are decoded only for preservation and explicit reselection. */
const preservedTaskAgentCompositionV2Schema = z.object({ schema_version: z.literal(2), source_selections: preservedTaskSourceSelectionsV2Schema, model_overrides: taskAgentModelOverridesSchema.optional() }).strict();
export const taskAgentCompositionSchema = z.union([currentTaskAgentCompositionSchema, preservedTaskAgentCompositionV2Schema, preservedTaskAgentCompositionSchema]);
export type TaskSourceSelections = z.infer<typeof taskSourceSelectionsSchema>;
export type CurrentTaskAgentComposition = z.infer<typeof currentTaskAgentCompositionSchema>;
export function currentTaskComposition(value?: TaskAgentCompositionV1): CurrentTaskAgentComposition | undefined {
  if (value && "schema_version" in value) {
    if (value.schema_version === 3) return value;
    const { knowledge, skills, styles } = value.source_selections;
    return { schema_version: 3, source_selections: { knowledge, skills, ...(styles?.[0] ? { style: { schema_version: 1, preset: styles[0] } } : {}) }, ...(value.model_overrides ? { model_overrides: value.model_overrides } : {}) };
  }
  if (value && (value.context_documents.length || value.selected_skills.length)) return undefined;
  return {schema_version:3, source_selections:{knowledge:[],skills:[]}, ...(value?.model_overrides ? {model_overrides:value.model_overrides} : {})};
}

export const taskSessionIdSchema = z.string()
  .regex(/^task_session_[a-z0-9]{26}$/u);

export const taskHistoryQuoteSchema = z.strictObject({
  task_session_id: taskSessionIdSchema,
  sequence: z.number().int().safe().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  offset: z.number().int().safe().nonnegative().optional(),
  display_title: taskDisplayTitleSchema,
  role: z.enum(["user", "assistant"]),
  excerpt: z.string().min(1).max(2000),
  turn: z.number().int().safe().nonnegative(),
  archived: z.boolean(),
});
export const taskHistoryQuotesSchema = z.array(taskHistoryQuoteSchema).min(1).max(4);
const taskHistoryCreditsSchema = z.array(taskHistoryQuoteSchema.omit({ excerpt:true })).min(1).max(4);
export type TaskHistoryQuote = z.infer<typeof taskHistoryQuoteSchema>;

export const taskSessionEventIdSchema = z.string()
  .regex(/^task_session_event_[a-z0-9]{26}$/u);

const taskSessionAgentSessionIdSchema = z.string()
  .regex(/^agt_[a-f0-9]{32}$/u);

export const taskSessionPhaseSchema = z.enum([
  "draft",
  "conversing",
  "planning",
  "awaiting_approval",
  "running",
  "idle",
]);

export const taskSessionOutcomeSchema = z.enum([
  "completed",
  "failed",
  "cancelled",
]);

const conversationTextSchema = z.string().min(1).max(MAX_CONVERSATION_TEXT_BYTES)
  .superRefine((value, context) => {
    if (
      textEncoder.encode(value).byteLength > MAX_CONVERSATION_TEXT_BYTES ||
      /[\u0000\u000b\u000c\u000e-\u001f\u007f]/u.test(value)
    ) {
      context.addIssue({
        code: "custom",
        message: "Conversation text is unsafe or exceeds its byte limit",
      });
    }
  });

/** Display-only recovery requests do not mutate the creator journal or its authority. */
export const taskSessionRecoveryMessageSchema = z.object({
  idempotency_key: z.string().regex(/^task_session_operation_[a-z0-9]{26}$/u),
  original_operation_id: z.string().regex(/^task_session_operation_[a-z0-9]{26}$/u),
  message: conversationTextSchema.refine(value => textEncoder.encode(value).byteLength <= 512),
  timestamp: isoDateTimeSchema,
  recorded_at: isoDateTimeSchema,
  after_sequence: z.number().int().safe().min(-1),
}).strict();

const taskSessionBaseSchema = z.object({
  // Visibility metadata only. The original task, run links and journal stay in place.
  archived_at: isoDateTimeSchema.optional(),
  agent_composition: taskAgentCompositionSchema.optional(),
  // Internal evidence committed atomically with the metadata CAS, never request input.
  creation_intent_activation: z.object({
    operation_id: z.string().regex(/^task_session_operation_[a-z0-9]{26}$/u),
    grant_digest: z.string().regex(/^[a-f0-9]{64}$/u),
  }).strict().optional(),
  agent_session_ids: z.array(taskSessionAgentSessionIdSchema).max(MAX_AGENT_SESSIONS),
  created_at: isoDateTimeSchema,
  current_agent_session_id: taskSessionAgentSessionIdSchema.optional(),
  current_planning_operation_id: z.string().regex(/^task_session_operation_[a-z0-9]{26}$/u).optional(),
  display_title: taskDisplayTitleSchema,
  kind: z.enum(["agent", "manual"]),
  last_outcome: taskSessionOutcomeSchema.optional(),
  manual_draft: manualTaskCreationDraftSchema.optional(),
  output_policy: taskOutputPolicySchema,
  persistence_warning: z.boolean().optional(),
  phase: taskSessionPhaseSchema,
  project_id: projectIdSchema.optional(),
  revision: z.number().int().safe().nonnegative(),
  recovery_messages: z.array(taskSessionRecoveryMessageSchema).max(128)
    .refine(messages => new Set(messages.map(message => message.idempotency_key)).size === messages.length)
    .optional(),
  run_task_ids: z.array(taskIdSchema).max(MAX_RUNS),
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
  updated_at: isoDateTimeSchema,
}).strict();

export const taskSessionSchema = taskSessionBaseSchema.superRefine((task, context) => {
  if(task.agent_composition && "schema_version" in task.agent_composition){
    const selected = currentTaskComposition(task.agent_composition)!.source_selections;
    for(const ref of [...selected.knowledge,...selected.skills,...(selected.style ? styleSelectionReferences(selected.style) : [])])if(ref.scope.kind==="project"&&ref.scope.project_id!==task.project_id)context.addIssue({code:"custom",path:["agent_composition","source_selections"],message:"Selected source belongs to another task scope"});
  }
  if (task.kind === "agent" && task.manual_draft !== undefined) {
    context.addIssue({
      code: "custom",
      message: "Agent task cannot contain a manual draft",
      path: ["manual_draft"],
    });
  }
  if (
    task.current_agent_session_id !== undefined &&
    !task.agent_session_ids.includes(task.current_agent_session_id)
  ) {
    context.addIssue({
      code: "custom",
      message: "Current Agent session must exist in task attempt history",
      path: ["current_agent_session_id"],
    });
  }
  if (task.phase === "awaiting_approval" && task.current_agent_session_id === undefined) {
    context.addIssue({
      code: "custom",
      message: "Approval phase requires a current Agent session",
      path: ["phase"],
    });
  }
  if (task.phase === "running" && task.run_task_ids.length === 0) {
    context.addIssue({
      code: "custom",
      message: "Running phase requires a linked Pipeline run",
      path: ["phase"],
    });
  }
  if (new Set(task.agent_session_ids).size !== task.agent_session_ids.length) {
    context.addIssue({
      code: "custom",
      message: "Agent session attempts must be unique",
      path: ["agent_session_ids"],
    });
  }
  if (new Set(task.run_task_ids).size !== task.run_task_ids.length) {
    context.addIssue({
      code: "custom",
      message: "Pipeline run identities must be unique",
      path: ["run_task_ids"],
    });
  }
  if (task.output_policy === "project" && task.project_id === undefined) {
    context.addIssue({
      code: "custom",
      message: "Project output requires a project binding",
      path: ["project_id"],
    });
  }
  if (Date.parse(task.updated_at) < Date.parse(task.created_at)) {
    context.addIssue({
      code: "custom",
      message: "Task session update timestamp cannot precede creation timestamp",
      path: ["updated_at"],
    });
  }
});

const taskConversationPayloadSchema = z.discriminatedUnion("type", [
  resourceActivityPayloadSchema,
  z.object({
    type:z.literal("creation.stage"), label:z.string().min(1).max(128),
    status:z.enum(["running","completed","failed","unknown","yielded","cancelled"]),
    review:z.boolean(),
    summary:creationProcessSummarySchema.optional(),
    rate_limit: conversationModelRateLimitSchema.optional(),
    interruption: creationConversationInterruptionSchema.optional(),
    workspace_failure: workspaceFailureCodeSchema.optional(),
    history_failure: historyReadFailureSchema.optional(),
    collaboration:collaborationProgressSchema.optional(),
  }).strict(),
  z.object({
    code: onePixErrorCodeSchema,
    reason: z.string().regex(/^[a-z0-9_]{1,64}$/u).optional(),
    retryable: z.boolean(),
    stage: z.enum(["context", "conversation", "planning", "cancellation"]),
    rate_limit: conversationModelRateLimitSchema.optional(),
    type: z.literal("assistant.failure"),
  }).strict(),
  z.object({
    message: conversationTextSchema,
    type: z.literal("user.message"),
    history_quotes: taskHistoryCreditsSchema.optional(), images: taskMessageImagesSchema.optional(),
  }).strict(),
  z.object({
    decision: z.enum(["continue", "plan"]),
    message: conversationTextSchema,
    rolling_summary: conversationTextSchema,
    rolling_summary_revision: z.number().int().safe().positive(),
    type: z.literal("assistant.reply"),
    previews:z.array(artifactRefSchema).max(32).optional(),
  }).strict(),
  z.object({
    agent_session_id: taskSessionAgentSessionIdSchema,
    request_sequence: z.number().int().safe().nonnegative(),
    type: z.literal("plan.linked"),
  }).strict(),
  z.object({
    source: z.enum(["agent", "manual"]),
    task_id: taskIdSchema,
    type: z.literal("run.linked"),
  }).strict(),
  z.object({
    item_count: z.number().int().safe().nonnegative(),
    kind: z.enum(["decision", "knowledge", "planning", "skills"]),
    status: z.enum(["completed", "failed", "running"]),
    type: z.literal("process.activity"),
  }).strict(),
  z.object({
    code: z.string().regex(/^[a-z0-9_]{1,64}$/u).optional(),
    notice: z.enum([
      "conversation_interrupted",
      "planning_failed",
      "planning_interrupted",
      "process_unavailable",
      "creation_no_progress",
      "task_cancelled",
    ]),
    type: z.literal("system.notice"),
    rate_limit: conversationModelRateLimitSchema.optional(),
  }).strict(),
]);

export const taskConversationEventSchema = z.object({
  creation:z.object({
    event_id:z.string().min(1).max(128),action_event_id:z.string().min(1).max(128).optional(),
    request_event_id:z.string().min(1).max(128).optional(),reply_to_event_id:z.string().min(1).max(128).optional(),
    document_revision:z.number().int().safe().nonnegative(),stage:creationStageSchema,timing:creationTimingSchema.optional(),
  }).strict().optional(),
  event_id: taskSessionEventIdSchema,
  payload: taskConversationPayloadSchema,
  schema_version: z.literal(1),
  sequence: z.number().int().safe().nonnegative(),
  task_session_id: taskSessionIdSchema,
  timestamp: isoDateTimeSchema,
}).strict();

export type TaskSessionId = z.infer<typeof taskSessionIdSchema>;
export type TaskSessionPhase = z.infer<typeof taskSessionPhaseSchema>;
export type TaskSessionOutcome = z.infer<typeof taskSessionOutcomeSchema>;
export type TaskSessionV1 = z.infer<typeof taskSessionSchema>;
export type TaskAgentCompositionV1 = z.infer<typeof taskAgentCompositionSchema>;
export type TaskConversationEventV1 = z.infer<typeof taskConversationEventSchema>;

import { z } from "zod";

import { isoDateTimeSchema, taskIdSchema } from "./ids.js";
import {
  projectIdSchema,
  taskDisplayTitleSchema,
  taskOutputPolicySchema,
} from "./project-workspace.js";
import { manualTaskCreationDraftSchema } from "./task-creation-draft.js";

const MAX_CONVERSATION_TEXT_BYTES = 64 * 1_024;
const MAX_AGENT_SESSIONS = 128;
const MAX_RUNS = 256;

const textEncoder = new TextEncoder();

export const taskSessionIdSchema = z.string()
  .regex(/^task_session_[a-z0-9]{26}$/u);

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

const taskSessionBaseSchema = z.object({
  agent_session_ids: z.array(taskSessionAgentSessionIdSchema).max(MAX_AGENT_SESSIONS),
  created_at: isoDateTimeSchema,
  current_agent_session_id: taskSessionAgentSessionIdSchema.optional(),
  display_title: taskDisplayTitleSchema,
  kind: z.enum(["agent", "manual"]),
  last_outcome: taskSessionOutcomeSchema.optional(),
  manual_draft: manualTaskCreationDraftSchema.optional(),
  output_policy: taskOutputPolicySchema,
  persistence_warning: z.boolean().optional(),
  phase: taskSessionPhaseSchema,
  project_id: projectIdSchema.optional(),
  revision: z.number().int().safe().nonnegative(),
  run_task_ids: z.array(taskIdSchema).max(MAX_RUNS),
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
  updated_at: isoDateTimeSchema,
}).strict();

export const taskSessionSchema = taskSessionBaseSchema.superRefine((task, context) => {
  if (task.kind === "agent" && task.manual_draft !== undefined) {
    context.addIssue({
      code: "custom",
      message: "Agent task cannot contain a manual draft",
      path: ["manual_draft"],
    });
  }
  if (
    task.kind === "manual" &&
    (
      task.agent_session_ids.length > 0 ||
      task.current_agent_session_id !== undefined ||
      ["conversing", "planning", "awaiting_approval"].includes(task.phase)
    )
  ) {
    context.addIssue({
      code: "custom",
      message: "Manual task cannot contain Agent state",
      path: ["kind"],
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
  if (
    ["planning", "awaiting_approval"].includes(task.phase) &&
    task.current_agent_session_id === undefined
  ) {
    context.addIssue({
      code: "custom",
      message: "Planning phase requires a current Agent session",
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
  z.object({
    message: conversationTextSchema,
    type: z.literal("user.message"),
  }).strict(),
  z.object({
    decision: z.enum(["continue", "plan"]),
    message: conversationTextSchema,
    rolling_summary: conversationTextSchema,
    rolling_summary_revision: z.number().int().safe().positive(),
    type: z.literal("assistant.reply"),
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
    kind: z.enum(["decision", "knowledge", "memory", "skills"]),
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
      "task_cancelled",
    ]),
    type: z.literal("system.notice"),
  }).strict(),
]);

export const taskConversationEventSchema = z.object({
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
export type TaskConversationEventV1 = z.infer<typeof taskConversationEventSchema>;

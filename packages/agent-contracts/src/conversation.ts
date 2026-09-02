import {
  contractVersionSchema,
  isoDateTimeSchema,
  taskSessionIdSchema,
} from "@onepix/domain";
import { z } from "zod";

import { isSecretBearingString } from "./safety.js";

const textEncoder = new TextEncoder();
const absolutePathOrUriPattern = /(?:^|[\s([{"'])(?:\/(?:Users|home|private|tmp|var|etc)\/|[A-Za-z]:\\|file:\/\/|https?:\/\/)/u;

function safeConversationText(maxBytes: number): z.ZodType<string> {
  return z.string().min(1).superRefine((value, context) => {
    if (
      textEncoder.encode(value).byteLength > maxBytes ||
      /[\u0000\u000b\u000c\u000e-\u001f\u007f]/u.test(value) ||
      isSecretBearingString(value) ||
      absolutePathOrUriPattern.test(value)
    ) {
      context.addIssue({
        code: "custom",
        message: "Conversation text is unsafe or exceeds its byte limit",
      });
    }
  });
}

const userMessageSchema = safeConversationText(64 * 1_024);
const turnTextSchema = safeConversationText(16 * 1_024);
const summaryTextSchema = safeConversationText(16 * 1_024);
const contextTextSchema = safeConversationText(8 * 1_024);
const labelSchema = safeConversationText(512);
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const safeIdentifierSchema = z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u);

export const agentConversationTurnSchema = z.object({
  role: z.enum(["assistant", "user"]),
  text: turnTextSchema,
}).strict();

export const agentConversationContextItemSchema = z.object({
  content: contextTextSchema,
  content_digest: sha256Schema,
  kind: z.enum(["knowledge", "memory"]),
  label: labelSchema,
}).strict();

export const agentConversationSkillSchema = z.object({
  id: safeIdentifierSchema,
  summary: contextTextSchema,
  version: contractVersionSchema,
}).strict();

export const agentConversationRequestSchema = z.object({
  context: z.array(agentConversationContextItemSchema).max(32),
  latest_user_message: userMessageSchema,
  planning_intent: z.enum(["auto", "user_requested"]),
  recent_turns: z.array(agentConversationTurnSchema).max(24),
  rolling_summary: summaryTextSchema.optional(),
  schema_version: z.literal(1),
  skills: z.array(agentConversationSkillSchema).max(32),
  task_session_id: taskSessionIdSchema,
}).strict().superRefine((request, context) => {
  if (textEncoder.encode(JSON.stringify(request)).byteLength > 256 * 1_024) {
    context.addIssue({ code: "custom", message: "Conversation request is too large" });
  }
});

export const agentConversationDecisionSchema = z.object({
  assistant_message: turnTextSchema,
  decision: z.enum(["continue", "plan"]),
  rolling_summary: summaryTextSchema,
  schema_version: z.literal(1),
}).strict();

export const agentConversationActivitySchema = z.object({
  item_count: z.number().int().safe().nonnegative(),
  kind: z.enum(["decision", "knowledge", "memory", "skills"]),
  schema_version: z.literal(1),
  sequence: z.number().int().safe().nonnegative(),
  status: z.enum(["completed", "failed", "running"]),
  task_session_id: taskSessionIdSchema,
  timestamp: isoDateTimeSchema,
}).strict();

export type AgentConversationTurnV1 = z.infer<typeof agentConversationTurnSchema>;
export type AgentConversationContextItemV1 = z.infer<
  typeof agentConversationContextItemSchema
>;
export type AgentConversationSkillV1 = z.infer<typeof agentConversationSkillSchema>;
export type AgentConversationRequestV1 = z.infer<typeof agentConversationRequestSchema>;
export type AgentConversationDecisionV1 = z.infer<typeof agentConversationDecisionSchema>;
export type AgentConversationActivityV1 = z.infer<typeof agentConversationActivitySchema>;

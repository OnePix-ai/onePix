import { creationResourceContextIssuesSchema } from "./creation-port.js";
import {
  resourceChangesPageSchema,
  artifactRefSchema,
  creationArtifactRevisionRefSchema,
  creationSourceLinkViewSchema, creationDocumentSchema,
  creationStageSchema,
  executionPolicySchema,
  projectIdSchema,
  taskSessionIdSchema,
  toolReferenceSchema,
} from "@onepix/domain";
import { z } from "zod";

import { portableJsonSchemaSchema } from "./json-schema.js";
import { preflightJsonValue, type JsonValue } from "./safety.js";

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
  side_effect: z.enum(["none", "local-read", "local-write", "external-cost", "research"]),
}).strict();

const observationSchema = z.object({
  operation_id: identifier,
  tool: toolReferenceSchema,
  status: z.enum(["succeeded", "failed", "running", "unknown"]),
  output: toolJson,
}).strict();


const reviewReferenceSchema = z.object({
  id: identifier, stage: creationStageSchema, document_revision: revision,
  artifacts: z.array(creationArtifactRevisionRefSchema).max(4096),
}).strict();

export const creationTurnSchema = z.object({
  schema_version: z.literal(1),
  task_session_id: taskSessionIdSchema,
  scope: z.enum(["global", "project"]),
  project_id: projectIdSchema.optional(),
  current_stage: creationStageSchema,
  phase: z.enum(["working", "awaiting_review", "completed"]),
  execution_policy: executionPolicySchema,
  document: creationDocumentSchema,
  source_links:z.object({items:z.array(creationSourceLinkViewSchema).max(128),truncated:z.boolean()}).strict().optional(),
  // Host projection only; decisions cannot write approvals or confirmations.
  review_state: z.object({
    pending_review: reviewReferenceSchema.optional(),
    confirmations: z.array(reviewReferenceSchema.extend({ confirmed_at: z.iso.datetime({ offset: true }) }).strict()).max(64),
  }).strict().optional(),
  messages: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    text: text(32_768),
    previews: z.array(artifactRefSchema).max(32),
  }).strict()).max(64),
  tools: z.array(toolDescriptorSchema).max(128),
  observations: z.array(observationSchema).max(64),
  resource_catalog: resourceChangesPageSchema,
  resource_context_issues: creationResourceContextIssuesSchema.default([]),
  remaining_model_calls: revision,
  remaining_tool_calls: revision,
}).strict().superRefine((turn, context) => {
  if ((turn.scope === "project") !== (turn.project_id !== undefined)) {
    context.addIssue({ code: "custom", path: ["scope"], message: "Scope must match project identity" });
  }
  if (turn.phase === "completed" && turn.current_stage !== "final") {
    context.addIssue({ code: "custom", path: ["phase"], message: "Only final work can be completed" });
  }
  const tools = turn.tools.map(({ tool }) => `${tool.id}@${tool.version}`);
  if (new Set(tools).size !== tools.length) {
    context.addIssue({ code: "custom", path: ["tools"], message: "Duplicate tool reference" });
  }
  if (new Set(turn.observations.map((entry) => entry.operation_id)).size !== turn.observations.length) {
    context.addIssue({ code: "custom", path: ["observations"], message: "Duplicate operation observation" });
  }
});

const decisionFields = {
  schema_version: z.literal(1),
  assistant_message: text(16_384),
};

export const creationDecisionSchema = z.discriminatedUnion("type", [
  z.object({
    ...decisionFields,
    type: z.literal("reply"),
    rolling_summary: text(32_768),
  }).strict(),
  z.object({
    ...decisionFields,
    type: z.literal("command"),
    tool: toolReferenceSchema,
    input: toolJson,
    skill_trial: z.object({schema_version:z.literal(1),trial_id:z.string().regex(/^trial_[a-zA-Z0-9_-]+$/u).max(128),example_id:identifier,check_id:identifier,input_digest:z.string().regex(/^[a-f0-9]{64}$/u)}).strict().optional(),
  }).strict(),
  z.object({
    ...decisionFields,
    type: z.literal("revise_document"),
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

export type CreationTurnV1 = z.infer<typeof creationTurnSchema>;
export type CreationDecisionV1 = z.infer<typeof creationDecisionSchema>;

export function parseCreationTurn(value: unknown): CreationTurnV1 {
  return creationTurnSchema.parse(jsonSnapshot(value, 2 * 1024 * 1024));
}

export function parseCreationDecision(value: unknown): CreationDecisionV1 {
  return creationDecisionSchema.parse(jsonSnapshot(value, 1024 * 1024));
}

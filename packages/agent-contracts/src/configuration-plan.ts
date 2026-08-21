import {
  isoDateTimeSchema,
  projectIdSchema,
  renderStyleIdSchema,
  renderStyleIntentSchema,
  renderStyleSpecSchema,
  sha256Schema,
  templateBundleRefSchema,
} from "@onepix/domain";
import { z } from "zod";

import { budgetPolicySchema } from "./budget.js";
import { portableJsonSchemaSchema } from "./json-schema.js";
import { agentSessionIdSchema } from "./session.js";
import {
  canonicalJsonValue,
  preflightSafeJsonValue,
  type JsonValue,
} from "./safety.js";

export const MAX_AGENT_CONFIGURATION_PLAN_STEPS = 64;
export const MAX_AGENT_CONFIGURATION_COMMANDS = 64;
export const MAX_AGENT_CONFIGURATION_CATALOG_ITEMS = 500;
export const MAX_AGENT_CONFIGURATION_INPUT_BYTES = 512 * 1_024;
export const MAX_AGENT_CONFIGURATION_DOCUMENT_BYTES = 1_024 * 1_024;

const configurationCommandIds = [
  "render-style.list",
  "render-style.create",
  "render-style.update",
  "render-style.remove",
  "library.read",
  "library.draft-upsert",
  "library.change-request",
] as const;

const textEncoder = new TextEncoder();
const goalSchema = z.string().trim().min(1).max(16_384);
const descriptionSchema = z.string().trim().min(1).max(1_024);
const revisionSchema = z.number().int().safe().nonnegative();
const stepIdSchema = z.string().regex(/^cfgstep_[a-f0-9]{32}$/u);
const configurationCommandReferenceSchema = z.object({
  id: z.enum(configurationCommandIds),
  version: z.literal("1.0.0"),
}).strict();

const boundedJsonValueSchema = z.unknown().transform((value, context): JsonValue => {
  const result = preflightSafeJsonValue(value, {
    maxArrayItems: 4_096,
    maxDepth: 64,
    maxNodes: 32_768,
    maxObjectKeys: 2_048,
    maxSerializedBytes: MAX_AGENT_CONFIGURATION_INPUT_BYTES,
    maxStringBytes: MAX_AGENT_CONFIGURATION_INPUT_BYTES,
  });
  if (!result.ok) {
    const issue = result.issues[0];
    context.addIssue({
      code: "custom",
      message: issue?.message ?? "Expected a bounded JSON value",
      path: issue?.path === undefined ? [] : [...issue.path],
    });
    return z.NEVER;
  }
  return result.value;
});

const renderStyleSummarySchema = z.object({
  base_bundle: templateBundleRefSchema,
  description: z.string().trim().max(500),
  display_name: z.string().trim().min(1).max(128),
  intent: renderStyleIntentSchema,
  render_style_id: renderStyleIdSchema,
  revision: revisionSchema,
  spec: renderStyleSpecSchema,
}).strict();

const renderStyleBuiltinSummarySchema = z.object({
  bundle: templateBundleRefSchema,
  canvas: z.object({
    dpr: z.literal(1),
    height: z.number().int().positive().max(16_384),
    width: z.number().int().positive().max(16_384),
  }).strict(),
  category: z.enum(["static", "image", "video"]),
  compatible_inputs: z.array(z.enum(["image", "video"])).max(2),
  display_name: z.string().trim().min(1).max(256),
  summary: z.string().trim().min(1).max(2_000),
  tags: z.array(z.string().trim().min(1).max(128)).max(16),
  visual_traits: z.array(z.string().trim().min(1).max(128)).max(16),
}).strict();

const libraryRecordSummarySchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
  kind: z.enum(["knowledge", "memory", "skill"]),
  revision: revisionSchema,
  status: z.enum(["active", "disabled", "draft", "invalid"]),
  updated_at: isoDateTimeSchema,
}).strict();

export const agentConfigurationCatalogQuerySchema = z.object({
  library_scope: z.union([z.literal("global"), projectIdSchema]),
  project_id: projectIdSchema.optional(),
}).strict().superRefine((query, context) => {
  if (
    (query.library_scope === "global" && query.project_id !== undefined) ||
    (query.library_scope !== "global" && query.project_id !== query.library_scope)
  ) {
    context.addIssue({ code: "custom", message: "Configuration catalog scope and project identity must match" });
  }
});

export const agentConfigurationCatalogSnapshotSchema = z.object({
  catalog_digest: sha256Schema,
  library_records: z.array(libraryRecordSummarySchema).max(MAX_AGENT_CONFIGURATION_CATALOG_ITEMS),
  query: agentConfigurationCatalogQuerySchema,
  render_style_builtins: z.array(renderStyleBuiltinSummarySchema).max(MAX_AGENT_CONFIGURATION_CATALOG_ITEMS),
  render_styles: z.array(renderStyleSummarySchema).max(MAX_AGENT_CONFIGURATION_CATALOG_ITEMS),
  schema_version: z.literal(1),
}).strict();

export const agentConfigurationPlanningCommandSchema = z.object({
  command: configurationCommandReferenceSchema,
  description: descriptionSchema,
  input_schema: portableJsonSchemaSchema,
  side_effect: z.enum(["local-read", "local-write", "none"]),
}).strict();

export const agentConfigurationPlanningRequestSchema = z.object({
  agent_session_id: agentSessionIdSchema,
  budget: budgetPolicySchema,
  catalog: agentConfigurationCatalogSnapshotSchema,
  commands: z.array(agentConfigurationPlanningCommandSchema)
    .min(1)
    .max(MAX_AGENT_CONFIGURATION_COMMANDS),
  goal: goalSchema,
  schema_version: z.literal(1),
}).strict().superRefine((request, context) => {
  const identities = request.commands.map(({ command }) => `${command.id}@${command.version}`);
  if (new Set(identities).size !== identities.length) {
    context.addIssue({ code: "custom", message: "Configuration catalog contains a duplicate command" });
  }
  assertSerializedDocumentBound(request, context);
});

export const agentConfigurationPlanStepSchema = z.object({
  command: configurationCommandReferenceSchema,
  depends_on: z.array(stepIdSchema).max(MAX_AGENT_CONFIGURATION_PLAN_STEPS),
  input: boundedJsonValueSchema,
  step_id: stepIdSchema,
}).strict().superRefine((step, context) => {
  if (new Set(step.depends_on).size !== step.depends_on.length) {
    context.addIssue({ code: "custom", message: "Configuration step contains a duplicate dependency" });
  }
});

export const agentConfigurationPlanCandidateSchema = z.object({
  budget: budgetPolicySchema,
  catalog_digest: sha256Schema,
  goal: goalSchema,
  schema_version: z.literal(1),
  steps: z.array(agentConfigurationPlanStepSchema).min(1).max(MAX_AGENT_CONFIGURATION_PLAN_STEPS),
}).strict().superRefine(assertSerializedDocumentBound);

export const agentConfigurationPlanSchema = agentConfigurationPlanCandidateSchema.safeExtend({
  digest: sha256Schema,
}).strict();

export function parseAgentConfigurationPlanCandidate(
  value: unknown,
): AgentConfigurationPlanCandidateV1 {
  const candidate = agentConfigurationPlanCandidateSchema.parse(value);
  const stepIds = new Set<string>();
  for (const step of candidate.steps) {
    if (stepIds.has(step.step_id)) throw new Error("Configuration plan contains a duplicate step identity");
    stepIds.add(step.step_id);
  }
  for (const step of candidate.steps) {
    for (const dependency of step.depends_on) {
      if (!stepIds.has(dependency)) throw new Error("Configuration plan contains an unknown dependency");
      if (dependency === step.step_id) throw new Error("Configuration plan dependency graph contains a cycle");
    }
  }
  assertAcyclic(candidate.steps);
  return candidate;
}

export async function createAgentConfigurationPlan(
  value: unknown,
): Promise<AgentConfigurationPlanV1> {
  const candidate = canonicalCandidate(parseAgentConfigurationPlanCandidate(value));
  return deepFreeze(agentConfigurationPlanSchema.parse({
    ...candidate,
    digest: await configurationPlanDigest(candidate),
  }));
}

export async function verifyAgentConfigurationPlanDigest(
  value: unknown,
): Promise<AgentConfigurationPlanV1> {
  const plan = agentConfigurationPlanSchema.parse(value);
  const candidate = canonicalCandidate(parseAgentConfigurationPlanCandidate(stripDigest(plan)));
  const expected = await configurationPlanDigest(candidate);
  if (plan.digest !== expected) throw new Error("Configuration plan digest does not match its contents");
  return deepFreeze(agentConfigurationPlanSchema.parse({ ...candidate, digest: plan.digest }));
}

export async function configurationCatalogDigest(
  value: Omit<AgentConfigurationCatalogSnapshotV1, "catalog_digest">,
): Promise<string> {
  const snapshot = agentConfigurationCatalogSnapshotSchema.omit({ catalog_digest: true }).parse(value);
  return sha256(canonicalJsonValue(snapshot as unknown as JsonValue));
}

function stripDigest(plan: AgentConfigurationPlanV1): AgentConfigurationPlanCandidateV1 {
  return {
    budget: plan.budget,
    catalog_digest: plan.catalog_digest,
    goal: plan.goal,
    schema_version: plan.schema_version,
    steps: plan.steps,
  };
}

function canonicalCandidate(
  candidate: AgentConfigurationPlanCandidateV1,
): AgentConfigurationPlanCandidateV1 {
  return agentConfigurationPlanCandidateSchema.parse({
    ...candidate,
    steps: candidate.steps.map((step) => ({
      ...step,
      depends_on: [...step.depends_on].sort(),
    })).sort((left, right) => left.step_id.localeCompare(right.step_id)),
  });
}

async function configurationPlanDigest(candidate: AgentConfigurationPlanCandidateV1): Promise<string> {
  return sha256(canonicalJsonValue(candidate as unknown as JsonValue));
}

async function sha256(value: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", textEncoder.encode(value));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function assertAcyclic(steps: readonly AgentConfigurationPlanStepV1[]): void {
  const dependencies = new Map(steps.map((step) => [step.step_id, step.depends_on]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (stepId: string): void => {
    if (visiting.has(stepId)) throw new Error("Configuration plan dependency graph contains a cycle");
    if (visited.has(stepId)) return;
    visiting.add(stepId);
    for (const dependency of dependencies.get(stepId) ?? []) visit(dependency);
    visiting.delete(stepId);
    visited.add(stepId);
  };
  for (const step of steps) visit(step.step_id);
}

function deepFreeze<T>(value: T, visited = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || visited.has(value)) return value;
  visited.add(value);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if ("value" in descriptor) deepFreeze(descriptor.value, visited);
  }
  return Object.freeze(value);
}

function assertSerializedDocumentBound(
  value: unknown,
  context: z.RefinementCtx,
): void {
  if (textEncoder.encode(JSON.stringify(value)).byteLength > MAX_AGENT_CONFIGURATION_DOCUMENT_BYTES) {
    context.addIssue({ code: "custom", message: "Agent configuration document exceeds byte limit" });
  }
}

export type AgentConfigurationCatalogSnapshotV1 = z.infer<typeof agentConfigurationCatalogSnapshotSchema>;
export type AgentConfigurationCatalogQueryV1 = z.infer<typeof agentConfigurationCatalogQuerySchema>;
export type AgentConfigurationPlanCandidateV1 = z.infer<typeof agentConfigurationPlanCandidateSchema>;
export type AgentConfigurationPlanStepV1 = z.infer<typeof agentConfigurationPlanStepSchema>;
export type AgentConfigurationPlanV1 = z.infer<typeof agentConfigurationPlanSchema>;
export type AgentConfigurationPlanningCommandV1 = z.infer<typeof agentConfigurationPlanningCommandSchema>;
export type AgentConfigurationPlanningRequestV1 = z.infer<typeof agentConfigurationPlanningRequestSchema>;

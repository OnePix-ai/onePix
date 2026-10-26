import { isoDateTimeSchema, toolReferenceSchema } from "@onepix/domain";
import { z } from "zod";

import { planningCommandRequestSchema } from "./command-request.js";
import {
  preflightSafeJsonValue,
  type JsonValue,
} from "./safety.js";

const encoder = new TextEncoder();
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const sourceIdSchema = z.string().regex(/^source_[a-f0-9]{16}$/u);
const boundedText = (maximumBytes: number) => z.string().trim().min(1).refine(
  (value) => encoder.encode(value).byteLength <= maximumBytes,
  `Text exceeds ${String(maximumBytes)} UTF-8 bytes`,
);
const canonicalPublicUrlSchema = z.string().max(2_048).superRefine((value, context) => {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username !== "" ||
      url.password !== "" ||
      url.hash !== "" ||
      (url.port !== "" && url.port !== "443") ||
      url.toString() !== value
    ) context.addIssue({ code: "custom", message: "Expected canonical public HTTPS URL" });
  } catch {
    context.addIssue({ code: "custom", message: "Expected canonical public HTTPS URL" });
  }
});

const researchJsonSchema = z.unknown().transform((value, context): JsonValue => {
  const result = preflightSafeJsonValue(value, {
    maxArrayItems: 4_096,
    maxDepth: 64,
    maxNodes: 32_768,
    maxObjectKeys: 2_048,
    maxSerializedBytes: 512 * 1_024,
    maxStringBytes: 256 * 1_024,
  });
  if (!result.ok) {
    context.addIssue({
      code: "custom",
      message: result.issues[0]?.message ?? "Expected bounded research JSON",
    });
    return z.NEVER;
  }
  return result.value;
});

export const planningResearchPhaseSchema = z.enum([
  "goal-brief",
  "research",
  "synthesis",
  "creative-development",
  "production-planning",
  "validation",
]);

export const researchSourceSchema = z.object({
  canonical_url: canonicalPublicUrlSchema,
  content_digest: digestSchema,
  retrieved_at: isoDateTimeSchema,
  source_id: sourceIdSchema,
  title: boundedText(512),
}).strict();

export const planningArtifactCandidateSchema = z.object({
  artifact_id: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
  content: researchJsonSchema,
  digest: digestSchema,
  kind: z.enum([
    "goal-brief",
    "research-dossier",
    "creative-brief",
    "screenplay",
    "shot-plan",
    "generation-plan",
  ]),
  source_ids: z.array(sourceIdSchema).max(256),
}).strict().superRefine((artifact, context) => {
  if (new Set(artifact.source_ids).size !== artifact.source_ids.length) {
    context.addIssue({ code: "custom", message: "Artifact source IDs must be unique" });
  }
});

export const planningResearchObservationSchema = z.object({
  command_id: z.string().regex(/^cmd_[a-f0-9]{32}$/u),
  output: researchJsonSchema,
  schema_version: z.literal(1),
  status: z.enum(["completed", "failed"]),
}).strict();

export const planningWorkerDecisionSchema = z.discriminatedUnion("type", [
  z.object({
    request: planningCommandRequestSchema,
    schema_version: z.literal(1),
    type: z.literal("command"),
  }).strict(),
  z.object({
    artifact: planningArtifactCandidateSchema,
    schema_version: z.literal(1),
    type: z.literal("artifact"),
  }).strict(),
  z.object({
    artifact_ids: z.array(z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u)).max(32),
    schema_version: z.literal(1),
    summary: boundedText(4_096),
    type: z.literal("complete"),
  }).strict(),
]);

export const planningResearchTurnSchema = z.object({
  required_artifact_kinds: z.array(z.string().regex(/^[a-z][a-z0-9.-]*$/u)).max(32),
  allowed_commands: z.array(toolReferenceSchema).max(64),
  artifacts: z.array(planningArtifactCandidateSchema).max(32),
  goal: boundedText(16_384),
  observations: z.array(planningResearchObservationSchema).max(128),
  phase: planningResearchPhaseSchema,
  schema_version: z.literal(1),
  sources: z.array(researchSourceSchema).max(256),
  task_id: z.string().regex(/^agtask_[a-f0-9]{32}$/u),
  turn: z.number().int().min(1).max(64),
}).strict();

export const planningResearchResultSchema = z.object({
  artifacts: z.array(planningArtifactCandidateSchema).max(32),
  request_count: z.number().int().min(0).max(64),
  schema_version: z.literal(1),
  sources: z.array(researchSourceSchema).max(256),
  status: z.enum(["completed", "skipped"]),
  tool_call_count: z.number().int().min(0).max(256),
}).strict().superRefine((result, context) => {
  const sourceIds = result.sources.map(({ source_id }) => source_id);
  if (new Set(sourceIds).size !== sourceIds.length) {
    context.addIssue({ code: "custom", message: "Research source IDs must be unique" });
  }
  if (result.status === "skipped" && (result.artifacts.length > 0 || result.sources.length > 0)) {
    context.addIssue({ code: "custom", message: "Skipped research cannot contain artifacts or sources" });
  }
  if (result.status === "completed" && result.artifacts.length === 0) {
    context.addIssue({ code: "custom", message: "Completed research requires artifacts" });
  }
  const admitted = new Set(sourceIds);
  for (const [artifactIndex, artifact] of result.artifacts.entries()) {
    for (const sourceId of artifact.source_ids) {
      if (!admitted.has(sourceId)) {
        context.addIssue({
          code: "custom",
          message: "Artifact source is not present in the research result",
          path: ["artifacts", artifactIndex, "source_ids"],
        });
      }
    }
  }
});

export type PlanningArtifactCandidateV1 = z.infer<typeof planningArtifactCandidateSchema>;
export type PlanningCommandObservationV1 = z.infer<typeof planningResearchObservationSchema>;
export type PlanningResearchPhase = z.infer<typeof planningResearchPhaseSchema>;
export type PlanningResearchResultV1 = z.infer<typeof planningResearchResultSchema>;
export type PlanningResearchTurnV1 = z.infer<typeof planningResearchTurnSchema>;
export type PlanningWorkerDecisionV1 = z.infer<typeof planningWorkerDecisionSchema>;
export type ResearchSourceV1 = z.infer<typeof researchSourceSchema>;

import {creationAnalysisRequestAuthorizationSchema} from "./creation-analysis.js";
import {projectIdSchema} from "./project-workspace.js";
import { z } from "zod";

import { creationStageSchema, type CreationStage } from "./creation-stage.js";
import { creationAssetReferencesSchema } from "./asset-version.js";

export { creationStageSchema, type CreationStage };

const revisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const executionPolicySchema = z.discriminatedUnion("mode", [
  z.object({
    schema_version: z.literal(1),
    mode: z.literal("direct"),
    submitted_input_revision: revisionSchema,
  }).strict(),
  z.object({
    schema_version: z.literal(1),
    mode: z.literal("plan_review"),
    approved_plan_revision: revisionSchema.nullable(),
  }).strict(),
  z.object({
    schema_version: z.literal(1),
    mode: z.literal("interactive"),
    auto_advance_through: creationStageSchema.optional(),
  }).strict(),
]);
export type ExecutionPolicyV1 = z.infer<typeof executionPolicySchema>;
/** Legacy budget metadata kept for reading and verifying existing records. */
export const creationCostPolicySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("unknown_allowed") }).strict(),
  z.object({ kind: z.literal("bounded"), max_cost_microunits: revisionSchema }).strict(),
]);
/** Host-issued original ceiling; a new action or grant never creates a replacement pool. */
export const creationParentAllowanceSchema=z.object({schema_version:z.literal(1),owner_id:z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/u),version:revisionSchema,max_calls:revisionSchema.nullable(),max_tool_calls:revisionSchema.min(1).nullable().optional(),max_no_progress_retries:z.number().int().min(0).max(10).optional(),max_cost_microunits:revisionSchema,cost_policy:creationCostPolicySchema.optional()}).strict();
export type CreationParentAllowanceV1=z.infer<typeof creationParentAllowanceSchema>;
export const creationAuthorizationSchema = z.object({
  schema_version: z.literal(1), execution_policy: z.discriminatedUnion("mode", [
    z.object({mode:z.literal("direct")}).strict(),
    z.object({mode:z.literal("plan_review")}).strict(),
    z.object({mode:z.literal("interactive"),auto_advance_through:creationStageSchema.optional()}).strict(),
  ]),
  analysis:creationAnalysisRequestAuthorizationSchema.optional(),
  assets:z.object({publish_global:z.boolean(),references:creationAssetReferencesSchema.optional(),read_project_ids:z.array(projectIdSchema).max(8).refine(ids=>new Set(ids).size===ids.length).optional()}).strict().optional(),
  capabilities: z.array(z.enum(["standard", "asset-based", "digital-human", "image-to-video", "action-transfer", "audio-transcription", "creation.compose", "asset.analysis", "asset-preparation", "short-drama", "series-production"])).min(1).max(11),
  budget: z.object({ max_calls: z.number().int().safe().min(1).nullable(),max_tool_calls:z.number().int().safe().min(1).nullable().optional(),max_no_progress_retries:z.number().int().min(0).max(10).optional(), cost_policy: creationCostPolicySchema.optional() }).strict(),
}).strict().refine(value=>value.capabilities.includes("asset.analysis") === (value.analysis!==undefined),"analysis_authorization_required");
export type CreationAuthorizationV1 = z.infer<typeof creationAuthorizationSchema>;

export type CreationStageConfirmation = { stage: CreationStage; revision: number };

export function canAdvanceCreationStage(
  policy: ExecutionPolicyV1,
  stage: CreationStage,
  revision: number,
  confirmation?: CreationStageConfirmation,
): boolean {
  const parsed = executionPolicySchema.safeParse(policy);
  if (
    !parsed.success ||
    !creationStageSchema.safeParse(stage).success ||
    !revisionSchema.safeParse(revision).success
  ) {
    return false;
  }
  const value = parsed.data;
  if (value.mode === "direct") {
    return true;
  }
  if (value.mode === "plan_review") {
    return value.approved_plan_revision !== null;
  }
  if (
    value.auto_advance_through &&
    creationStageSchema.options.indexOf(stage) <=
      creationStageSchema.options.indexOf(value.auto_advance_through)
  ) {
    return true;
  }
  return confirmation?.stage === stage && confirmation.revision === revision;
}

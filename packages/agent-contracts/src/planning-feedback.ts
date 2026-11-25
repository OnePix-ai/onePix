import { z } from "zod";

export const agentPlanningGuardSchema = z.enum([
  "validation_context_invalid", "session_context_mismatch", "pipeline_not_registered",
  "allocated_artifact_mismatch", "model_policy_mismatch", "candidate_invalid",
  "model_digest_mismatch", "skill_not_registered", "candidate_pipeline_mismatch",
  "candidate_artifacts_mismatch", "candidate_budget_mismatch", "candidate_constraints_mismatch",
  "candidate_capabilities_mismatch", "tool_estimate_mismatch", "approval_estimate_mismatch",
  "resource_citation_context_mismatch", "resource_citation_proof_mismatch", "section_citation_missing",
  "candidate_citation_missing", "locked_shot_identity_mismatch", "locked_visual_source_mismatch", "locked_shot_clock_mismatch",
  "required_continuity_pipeline_mismatch", "native_continuity_shot_identity_mismatch",
  "native_work_output_mismatch", "native_work_identity_mismatch",
  "native_continuity_recipe_invalid", "native_continuity_subject_missing", "native_continuity_invariants_missing",
  "native_asset_view_unprepared",
  "native_continuity_subject_scope_mismatch", "native_continuity_reference_missing", "native_continuity_reference_role_unsupported", "native_continuity_voice_mismatch", "native_continuity_voice_pin_ambiguous",
  "locked_continuity_shot_identity_mismatch", "continuity_generation_required",
  "standard_continuity_video_capability_mismatch",
  "tool_not_registered", "tool_not_allowed_by_skill", "tool_not_allowed_in_stage",
  "tool_approval_missing", "execution_model_unavailable", "model_output_schema_mismatch",
  "unexpected_internal_failure",
]);

const issueSchema = z.object({
  code: z.enum(["invalid_type", "too_big", "too_small", "invalid_format", "not_multiple_of", "unrecognized_keys", "invalid_union", "invalid_key", "invalid_element", "invalid_value", "custom"]),
  path: z.array(z.union([z.string().max(64).regex(/^[A-Za-z_][A-Za-z0-9_-]*$/u), z.number().int().safe().nonnegative().max(65535)])).max(16),
  expected_type: z.enum(["string", "number", "boolean", "object", "array", "null"]).optional(),
}).strict();
const base = {
  schema_version: z.literal(1),
  boundary: z.enum(["candidate_schema", "execution_input", "normalization", "validation"]),
};
/** Finite host observations only: no rejected output, validator prose or new authority. */
export const agentPlanningFeedbackV1Schema = z.discriminatedUnion("kind", [
  z.object({ ...base, kind: z.literal("validation"), issues: z.array(issueSchema).min(1).max(16) }).strict(),
  z.object({ ...base, kind: z.literal("guard"), guard: agentPlanningGuardSchema, shot_number: z.number().int().min(1).max(128).optional() }).strict(),
  z.object({ ...base, kind: z.literal("unexpected") }).strict(),
]);
export type AgentPlanningFeedbackV1 = z.infer<typeof agentPlanningFeedbackV1Schema>;

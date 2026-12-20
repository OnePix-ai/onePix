import { AgentPlanningFailure, agentPlanningFeedbackV1Schema, type AgentPlanningFeedbackV1 } from "@onepix/agent-contracts";
import { z } from "zod";
import { NativeContinuityShotError } from "@onepix/application";
import { AgentExecutionModelUnavailableError } from "./plan-validator.js";
import { executionInputValidationDiagnostic } from "./execution-input-validation.js";
import { StandardContinuityVideoCapabilityError } from "./standard-continuity-capabilities.js";

const guards = {
  "Invalid plan validation context": "validation_context_invalid",
  "Agent session does not match the planning context": "session_context_mismatch",
  "Requested pipeline is not registered in the planning context": "pipeline_not_registered",
  "Allocated artifact snapshot does not match the planning request": "allocated_artifact_mismatch",
  "Resolved model policy does not match the planning context": "model_policy_mismatch",
  "Invalid Agent planning candidate": "candidate_invalid",
  "Model digest does not match the selected planning model": "model_digest_mismatch",
  "Selected Skill is not registered in the planning context": "skill_not_registered",
  "Candidate Pipeline does not match the request and typed execution request": "candidate_pipeline_mismatch",
  "Candidate artifacts do not match Utility-allocated artifacts": "candidate_artifacts_mismatch",
  "Candidate budget does not match the caller-selected budget": "candidate_budget_mismatch",
  "Candidate constraints do not match the planning request": "candidate_constraints_mismatch",
  "Candidate capabilities do not match the planning request": "candidate_capabilities_mismatch",
  "Candidate Tool-call estimate does not match the plan": "tool_estimate_mismatch",
  "Candidate approval estimate does not match the plan": "approval_estimate_mismatch",
  "Shared resource citation differs from retained context bytes": "resource_citation_context_mismatch",
  "Shared resource citation text does not match its owner proof": "resource_citation_proof_mismatch",
  "Shared section citation is absent from retained source guidance": "section_citation_missing",
  "Candidate citation is absent from the assembled context": "candidate_citation_missing",
  "Planning must preserve the original locked visual source": "locked_visual_source_mismatch",
  "Planning must preserve original locked stable shot identities": "locked_shot_identity_mismatch",
  "Planning must preserve the original locked shot frame clock": "locked_shot_clock_mismatch",
  "Planning must use short-drama to realize required continuity preparation": "required_continuity_pipeline_mismatch",
  "Planning must preserve original continuity shot identities in the native recipe": "native_continuity_shot_identity_mismatch",
  "Planning must preserve the original work output in the native recipe": "native_work_output_mismatch",
  "Planning must preserve the original work identity in the native recipe": "native_work_identity_mismatch",
  "Planning must preserve the original work reference": "native_work_identity_mismatch",
  "creation_continuity_native:recipe_invalid": "native_continuity_recipe_invalid",
  "creation_continuity_native:work_mismatch": "native_work_identity_mismatch",
  "creation_continuity_native:shot_identity_mismatch": "native_continuity_shot_identity_mismatch",
  "creation_continuity_native:subject_missing": "native_continuity_subject_missing",
  "creation_continuity_native:invariants_missing": "native_continuity_invariants_missing",
  "asset_missing_view_not_authorized": "native_asset_view_unprepared",
  "asset_secondary_view_reference_required": "native_asset_view_unprepared",
  "creation_continuity_native:subject_not_in_shot": "native_continuity_subject_scope_mismatch",
  "creation_continuity_native:reference_missing": "native_continuity_reference_missing",
  "creation_continuity_native:reference_role_unsupported": "native_continuity_reference_role_unsupported",
  "creation_continuity_native:voice_mismatch": "native_continuity_voice_mismatch",
  "creation_continuity_native:voice_pin_ambiguous": "native_continuity_voice_pin_ambiguous",
  "Planning must preserve original locked continuity shot identities": "locked_continuity_shot_identity_mismatch",
  "Planning must preserve conditioned generation for required continuity inputs": "continuity_generation_required",
} as const;
const toolGuards = [
  ["Candidate Tool is not registered: ", "tool_not_registered"],
  ["Candidate Tool is not allowed by the selected Skill: ", "tool_not_allowed_by_skill"],
  ["Candidate Tool is not allowed in plan stage ", "tool_not_allowed_in_stage"],
  ["Candidate Tool requires an approval point at stage ", "tool_approval_missing"],
] as const;
type Guard = typeof guards[keyof typeof guards] | typeof toolGuards[number][1] | "execution_model_unavailable" | "standard_continuity_video_capability_mismatch" | "model_output_schema_mismatch" | "unexpected_internal_failure";
const fields = new Set(["schema_version", "execution_request", "input", "kind", "model_digest", "plan", "skill", "citations", "id", "version", "pipeline", "budget", "constraints", "capability_requirements", "target_artifacts", "approval_points", "estimates", "max_steps", "steps", "description", "stage", "tools", "tool_calls", "cost_microunits", "time_ms", "max_tool_calls", "max_cost_microunits", "max_time_ms", "max_approval_points", "authoring", "output", "fps", "numerator", "denominator", "width", "height", "duration_frames", "duration_tolerance_frames", "shots", "locked", "visual", "duration", "caption", "revision", "creation_work", "resources", "template", "speech", "selection", "provider_id", "model_id", "mode", "voice_id", "speed", "language", "narration", "audio_tracks", "timeline", "clips"]);
const issueCodes = new Set(["invalid_type", "too_big", "too_small", "invalid_format", "not_multiple_of", "unrecognized_keys", "invalid_union", "invalid_key", "invalid_element", "invalid_value", "custom"]);
for (const field of ["video", "audio_mode", "dialogue_route", "speaking_role_id", "utterances", "route_id", "postprocess", "lip_sync", "role_id", "utterance_id", "asset_preparation", "style", "art", "brand", "camera", "layout"]) fields.add(field);

export interface PlanningValidationFailureDiagnostic {
  readonly schema_version: 1;
  readonly agent_session_id: string;
  readonly attempt: 1 | 2;
  readonly boundary: "normalization" | "validation";
  readonly kind: "guard" | "validation" | "unexpected";
  readonly guard?: Guard;
  readonly shot_number?: number | undefined;
  readonly issues?: readonly { readonly code: string; readonly path: readonly (string | number)[] }[];
}

/** Project a validation error before any public wrapping discards its finite facts. */
export function planningValidationFeedback(error: unknown, boundary: "normalization" | "validation"): AgentPlanningFeedbackV1 {
  const base = { schema_version: 1 as const, boundary };
  const execution = executionInputValidationDiagnostic(error);
  if (execution) return agentPlanningFeedbackV1Schema.parse({
    ...base, kind: "validation", issues: execution.issues.map(issue => ({
      code: issue.code, path: ["execution_request", ...issue.path].slice(0, 16),
      ...(issue.production ? { production:issue.production } : {}),
      ...(issue.expected_type === undefined ? {} : { expected_type: issue.expected_type }),
    })),
  });
  if (error instanceof z.ZodError) return agentPlanningFeedbackV1Schema.parse({ ...base, kind: "validation", issues: error.issues.slice(0, 8).map(issue => ({
    code: issueCodes.has(issue.code) ? issue.code : "custom",
    path: issue.path.slice(0, 8).map(part => typeof part === "number" && Number.isSafeInteger(part) && part >= 0 && part <= 65535 ? part : typeof part === "string" && fields.has(part) ? part : "field"),
    ...(issue.code === "invalid_type" && ["string", "number", "boolean", "object", "array", "null"].includes(issue.expected) ? { expected_type: issue.expected } : {}),
  })) });
  if (error instanceof AgentExecutionModelUnavailableError) return { ...base, kind: "guard", guard: "execution_model_unavailable" };
  if (error instanceof StandardContinuityVideoCapabilityError) return {
    ...base, kind: "guard", guard: "standard_continuity_video_capability_mismatch",
    ...(error.shotNumber !== undefined ? { shot_number: error.shotNumber } : {}),
  };
  if (error instanceof AgentPlanningFailure) {
    if (error.diagnostic.planning_feedback) return error.diagnostic.planning_feedback;
    const reason = error.diagnostic.reason;
    if (reason === "model_output_schema_mismatch" || reason === "unexpected_internal_failure") return { ...base, kind: "guard", guard: reason };
  }
  if (error instanceof Error) {
    if (Object.hasOwn(guards, error.message)) return {
      ...base, kind: "guard", guard: guards[error.message as keyof typeof guards],
      ...(error instanceof NativeContinuityShotError && error.shotNumber >= 1 && error.shotNumber <= 128
        ? { shot_number: error.shotNumber } : {}),
    };
    const tool = toolGuards.find(([prefix]) => error.message.startsWith(prefix));
    if (tool) return { ...base, kind: "guard", guard: tool[1] };
  }
  return { ...base, kind: "unexpected" };
}

/** Only finite facts cross this optional observer; rejected content never does. */
export function planningValidationFailureDiagnostic(error: unknown, agentSessionId: string, attempt: number, boundary: PlanningValidationFailureDiagnostic["boundary"]): PlanningValidationFailureDiagnostic | undefined {
  if (!/^agt_[a-f0-9]{32}$/u.test(agentSessionId) || (attempt !== 1 && attempt !== 2)) return undefined;
  const base: Pick<PlanningValidationFailureDiagnostic, "schema_version" | "agent_session_id" | "attempt" | "boundary"> = { schema_version: 1, agent_session_id: agentSessionId, attempt, boundary };
  const feedback = planningValidationFeedback(error, boundary);
  return { ...feedback, ...base };
}

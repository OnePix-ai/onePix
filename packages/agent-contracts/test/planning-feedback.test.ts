import { expect, test } from "vitest";
import { AgentPlanningFailure, agentPublicDiagnosticV1Schema } from "@onepix/agent-contracts";

test("persists finite planning observations in public diagnostics without accepting arbitrary fields", () => {
  const diagnostic = {
    schema_version: 1,
    stage: "plan_validation",
    reason: "model_output_schema_mismatch",
    planning_feedback: {
      schema_version: 1, boundary: "validation", kind: "guard",
      guard: "required_continuity_pipeline_mismatch",
    },
  };
  expect(agentPublicDiagnosticV1Schema.safeParse(diagnostic).success).toBe(true);
  const failure = new AgentPlanningFailure({ code: "invalid_model_output", diagnostic: diagnostic as never, retryable: true });
  expect(JSON.parse(JSON.stringify(failure.diagnostic))).toEqual(diagnostic);
  expect(agentPublicDiagnosticV1Schema.safeParse({ ...diagnostic, planning_feedback: { ...diagnostic.planning_feedback, rejected_output: "private" } }).success).toBe(false);
  expect(agentPublicDiagnosticV1Schema.safeParse({ ...diagnostic, planning_feedback: { ...diagnostic.planning_feedback, guard: "private-provider-message" } }).success).toBe(false);
  expect(agentPublicDiagnosticV1Schema.safeParse({ ...diagnostic, planning_feedback: { schema_version: 1, boundary: "candidate_schema", kind: "validation", issues: Array.from({ length: 17 }, () => ({ code: "custom", path: [] })) } }).success).toBe(false);
});

test("accepts only the finite native shot voice-pin ambiguity guard", () => {
  const diagnostic = { schema_version: 1, stage: "plan_validation", reason: "model_output_schema_mismatch", planning_feedback: {
    schema_version: 1, boundary: "validation", kind: "guard", guard: "native_continuity_voice_pin_ambiguous",
  } };
  expect(agentPublicDiagnosticV1Schema.safeParse(diagnostic).success).toBe(true);
  expect(agentPublicDiagnosticV1Schema.safeParse({ ...diagnostic, planning_feedback: { ...diagnostic.planning_feedback, role_id: "invented_target" } }).success).toBe(false);
});

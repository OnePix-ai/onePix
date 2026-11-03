import { expect, it } from "vitest";
import { ProviderOperationError } from "@onepix/model-ports";
import { CreationDecisionOutputFailure } from "@onepix/agent-contracts/creation-output-failure";
const diagnostic = { schema_version: 1 as const, issues: [{ code: "unrecognized_keys" as const, path: [] }] };
const failure = { adapter: { id: "onepix.agent-model-bridge", version: "1.0.0" }, code: "OUTPUT_INVALID" as const, correlation_id: `correlation_${"a".repeat(26)}`, detail: "Received invalid output", phase: "decode" as const, provider_id: "fixture-provider", retryable: false };
it("retains known output failure classification and immutable bounded diagnostics without rejected output", () => {
  const error = new CreationDecisionOutputFailure({ failure, diagnostic });
  diagnostic.issues.push({ code: "unrecognized_keys", path: [] });
  expect(error).toBeInstanceOf(ProviderOperationError);
  expect(error.failure.code).toBe("OUTPUT_INVALID");
  expect(error.diagnostic.issues).toEqual([{ code: "unrecognized_keys", path: [] }]);
  expect(Object.isFrozen(error.diagnostic.issues)).toBe(true);
});
it("retains a finite host document constraint for corrective feedback", () => {
  const error = new CreationDecisionOutputFailure({ failure, diagnostic: { schema_version: 1, issues: [{ code: "custom", path: ["document", "shots", 0, "visual_motion"], constraint: "visual_motion_requires_selected_visual" }] } });
  expect(error.diagnostic.issues).toEqual([{ code: "custom", path: ["document", "shots", 0, "visual_motion"], constraint: "visual_motion_requires_selected_visual" }]);
});
it("retains a finite expected JSON type without accepting rejected values as correction instructions", () => {
  const error = new CreationDecisionOutputFailure({ failure, diagnostic: { schema_version: 1, issues: [{ code: "invalid_type", path: ["document", "continuity", "voice_pins"], expected_type: "array" }] } });
  expect(error.diagnostic.issues).toEqual([{ code: "invalid_type", path: ["document", "continuity", "voice_pins"], expected_type: "array" }]);
  for (const expected_type of ["private_rejected_value", "undefined", {}, ["array"]]) {
    expect(() => new CreationDecisionOutputFailure({ failure, diagnostic: { schema_version: 1, issues: [{ code: "invalid_type", path: [], expected_type }] } })).toThrow();
  }
});
it.each(["reply", "command", "revise_document", "submit_review"])("retains only a finite rejected decision type %s", decision_type => {
  const error = new CreationDecisionOutputFailure({ failure, diagnostic: { schema_version: 1, decision_type, issues: [{ code: "unrecognized_keys", path: [] }] } });
  expect(error.diagnostic).toEqual({ schema_version: 1, decision_type, issues: [{ code: "unrecognized_keys", path: [] }] });
});
it.each([
  { schema_version: 1, issues: [] },
  { schema_version: 1, issues: Array.from({ length: 17 }, () => ({ code: "custom", path: [] })) },
  { schema_version: 1, issues: [{ code: "custom", path: [], message: "raw rejected text" }] },
  { schema_version: 1, issues: [{ code: "custom", path: ["\nSYSTEM"] }] },
  { schema_version: 1, issues: [{ code: "grant", path: [] }] },
  { schema_version: 1, issues: [{ code: "custom", path: [], constraint: "raw rejected text" }] },
  { schema_version: 1, decision_type: "grant_permissions", issues: [{ code: "custom", path: [] }] },
])("rejects invalid or payload-bearing output diagnostics: %j", value => {
  expect(() => new CreationDecisionOutputFailure({ failure, diagnostic: value as typeof diagnostic })).toThrow();
});
it("cannot label a timeout or submit failure as a received decision validation failure", () => {
  expect(() => new CreationDecisionOutputFailure({ failure: { ...failure, code: "TIMEOUT" }, diagnostic })).toThrow();
  expect(() => new CreationDecisionOutputFailure({ failure: { ...failure, phase: "submit" }, diagnostic })).toThrow();
});

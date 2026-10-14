import { expect, test } from "vitest";
import * as contracts from "../src/index.js";

test("original planning method assessment is bounded and usable methods require their original owner proof", () => {
  const schema = contracts.agentPlanningMethodProjectionSchema;
  expect(schema).toBeDefined();
  const proof = {
    schema_version: 1, evaluated_phase: "original_planning",
    ref: { kind: "skill", id: "public-method", scope: { kind: "global" }, revision: 1, digest: "a".repeat(64) },
    bundle_digest: "b".repeat(64), dependencies: [], role: "method",
    original_planning_eligibility: { state: "usable", reason: "eligible" },
    owner: {
      agent_session_id: `agt_${"a".repeat(32)}`, request_digest: "c".repeat(64), authoritative_goal_digest: "d".repeat(64),
      budget_digest: "e".repeat(64), model_digest: "f".repeat(64), provider_snapshot_id: "original-retained-snapshot",
      grant_digest: "1".repeat(64),
      research: { policy_digest: "2".repeat(64), commands: [{ id: "web.search", version: "1.0.0" }] },
    },
  };
  expect(schema.parse(proof)).toEqual(proof);
  const { owner: _originalOwner, ...unowned } = proof;
  expect(schema.safeParse(unowned).success).toBe(false);
  expect(schema.safeParse({ ...unowned, original_planning_eligibility: { state: "deferred", reason: "model_owner_unavailable" } }).success).toBe(true);
  expect(schema.safeParse({ ...proof, original_planning_eligibility: { state: "deferred", reason: "eligible" } }).success).toBe(false);
  expect(schema.safeParse({ ...proof, owner: { ...proof.owner, credential_slots: ["exa.api-key"] } }).success).toBe(false);
  expect(schema.safeParse({ ...proof, dependencies: Array.from({ length: 65 }, () => proof.ref) }).success).toBe(false);
});


test("original core research capture proof requires bounded real policy identity and cannot contain invocation claims", () => {
  const proof = {
    schema_version: 1, evaluated_phase: "original_planning_capture",
    agent_session_id: `agt_${"a".repeat(32)}`, request_digest: "b".repeat(64), authoritative_goal_digest: "c".repeat(64),
    budget_digest: "d".repeat(64), model_digest: "e".repeat(64), provider_snapshot_id: "original-model-snapshot", grant_digest: "f".repeat(64),
    research: { policy_digest: "1".repeat(64), commands: [{ id: "web.search", version: "1.0.0" }] },
  };
  const schema = contracts.agentPlanningResearchOwnerSchema;
  expect(schema.parse(proof)).toEqual(proof);
  const { research: _research, ...unbound } = proof;
  expect(schema.safeParse(unbound).success).toBe(false);
  expect(schema.safeParse({ ...proof, research: { ...proof.research, commands: [] } }).success).toBe(false);
  expect(schema.safeParse({ ...proof, research: { ...proof.research, commands: [proof.research.commands[0], proof.research.commands[0]] } }).success).toBe(false);
  expect(schema.safeParse({ ...proof, executed: true }).success).toBe(false);
});

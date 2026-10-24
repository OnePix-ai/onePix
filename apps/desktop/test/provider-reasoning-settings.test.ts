import { describe, expect, it } from "vitest";
import { agentModelOverridesSchema } from "@onepix/agent-contracts";
import { ipcChannels, ipcContract, taskSessionCreateAgentRequestSchema, taskSessionUpdateRequestSchema } from "@onepix/contracts";
import { taskSessionSchema } from "@onepix/domain";
import { buildTaskComposition } from "../src/renderer/src/features/tasks/task-source-composition.js";
import { providerProfileUpdateCommandSchema, providerGlobalModelSettingsSchema } from "../src/main/provider-profile-mutations.js";

describe("reasoning settings", () => {
  it("accepts per-task and global intent while rejecting arbitrary thinking controls", () => {
    expect(agentModelOverridesSchema.safeParse({ schema_version: 2, reasoning_mode: "deep" }).success).toBe(true);
    expect(agentModelOverridesSchema.safeParse({ schema_version: 2, reasoning_mode: "max" }).success).toBe(false);
    expect(providerGlobalModelSettingsSchema.safeParse({ agent_defaults: { reasoning_mode: "fast" }, defaults: {} }).success).toBe(true);
  });
  it("accepts explicit per-model declarations through the existing provider update boundary", () => {
    expect(providerProfileUpdateCommandSchema.safeParse({ profile_id: "provider_profile_01j10000000000000000000000", model_settings: [{ model_id: "arbitrary", context_window_tokens: 131072, reasoning_capability: { schema_version: 1, dialect: "reasoning-effort", efforts: ["low", "high", "max"], json_mode: "supported" } }] }).success).toBe(true);
  });
});

it.each(["auto", "fast", "deep"] as const)("round-trips task %s thinking through composition, create, update and stored task contracts", reasoning_mode => {
  const overrides = agentModelOverridesSchema.parse({ schema_version: 2, reasoning_mode });
  const composition = buildTaskComposition({ knowledge: [], skills: [] }, overrides);
  const task_session_id = `task_session_${"a".repeat(26)}`;
  const common = { schema_version: 1 as const, task_session_id, idempotency_key: `task_session_operation_${"b".repeat(26)}`, agent_composition: composition };
  expect(taskSessionCreateAgentRequestSchema.parse({ ...common, display_title: "Rabbit", output_policy: "global" }).agent_composition).toEqual(composition);
  expect(taskSessionUpdateRequestSchema.parse({ ...common, expected_revision: 0 }).agent_composition).toEqual(composition);
  expect(taskSessionSchema.parse({ schema_version: 1, task_session_id, revision: 0, kind: "agent", phase: "conversing", display_title: "Rabbit", output_policy: "global", agent_composition: composition, agent_session_ids: [], run_task_ids: [], created_at: "2026-10-24T00:00:00Z", updated_at: "2026-10-24T00:00:00Z" }).agent_composition).toEqual(composition);
});

it("allows a bounded multi-edit above 64 models through native and renderer update contracts", () => {
  const command = { profile_id: "provider_profile_01j10000000000000000000000", model_settings: Array.from({ length: 65 }, (_, index) => ({ model_id: `catalog-model-${index}`, context_window_tokens: 65536 })) };
  expect(providerProfileUpdateCommandSchema.parse(command)).toEqual(command);
  expect(ipcContract[ipcChannels.providerUpdate].request.parse(command)).toEqual(command);
});

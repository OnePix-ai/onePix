import { describe, expect, it } from "vitest";
import { agentModelOverridesSchema } from "@onepix/agent-contracts";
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

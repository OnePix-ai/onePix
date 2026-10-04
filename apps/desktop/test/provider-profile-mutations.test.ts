import { describe, expect, it } from "vitest";

import {
  providerAgentDefaultSetCommandSchema,
  providerDefaultSetCommandSchema,
  providerProfileCreateCommandSchema,
  providerProfileRemoveCommandSchema,
  providerProfileUpdateCommandSchema,
} from "../src/main/provider-profile-mutations.js";

const PROFILE_ID = "provider_profile_01j00000000000000000000000";

describe("provider profile mutation commands", () => {
  it("accepts only narrow create and remove authority", () => {
    expect(providerProfileCreateCommandSchema.parse({
      alias: "  Production  ",
      endpoint: { origin: "https://production.example" },
      limits: { concurrency: 4, total_timeout_ms: 90_000 },
      model_ids: ["production-model"],
      template_id: "openai-compatible",
    })).toEqual({
      alias: "Production",
      endpoint: { origin: "https://production.example" },
      limits: { concurrency: 4, total_timeout_ms: 90_000 },
      model_ids: ["production-model"],
      template_id: "openai-compatible",
    });
    expect(providerProfileCreateCommandSchema.safeParse({
      limits: {},
      template_id: "openai-compatible",
    }).success).toBe(false);
    expect(providerProfileRemoveCommandSchema.parse({ profile_id: PROFILE_ID }))
      .toEqual({ profile_id: PROFILE_ID });

    for (const authority of [
      { adapter: { id: "attacker", version: "1.0.0" } },
      { credential_ref: "credential_01j00000000000000000000000" },
      { enabled: true },
      { profile_id: PROFILE_ID },
      { provider_id: "attacker" },
      { result_origins: ["https://attacker.example"] },
      { template_version: 999 },
    ]) {
      expect(providerProfileCreateCommandSchema.safeParse({
        ...authority,
        template_id: "openai-compatible",
      }).success).toBe(false);
    }
    expect(providerProfileRemoveCommandSchema.safeParse({
      profile_id: PROFILE_ID,
      credential_ref: "credential_01j00000000000000000000000",
    }).success).toBe(false);
  });

  it("accepts only declared user-editable update fields", () => {
    expect(providerProfileUpdateCommandSchema.parse({
      alias: "Production",
      enabled: true,
      endpoint: { origin: "https://api.example" },
      model_ids: ["fixture-model"],
      profile_id: PROFILE_ID,
    })).toEqual({
      alias: "Production",
      enabled: true,
      endpoint: { origin: "https://api.example" },
      model_ids: ["fixture-model"],
      profile_id: PROFILE_ID,
    });
    for (const authority of [
      { adapter: { id: "attacker", version: "1.0.0" } },
      { credential_ref: "credential_01j00000000000000000000000" },
      { provider_id: "attacker" },
      { result_origins: ["https://attacker.example"] },
      { template_id: "attacker" },
    ]) {
      expect(providerProfileUpdateCommandSchema.safeParse({
        ...authority,
        profile_id: PROFILE_ID,
      }).success).toBe(false);
    }
  });

  it("requires one exact profile/model/capability default identity", () => {
    expect(providerDefaultSetCommandSchema.parse({
      capability: "text",
      model_id: "gpt-4.1-mini",
      profile_id: PROFILE_ID,
    })).toEqual({
      capability: "text",
      model_id: "gpt-4.1-mini",
      profile_id: PROFILE_ID,
    });
    expect(providerDefaultSetCommandSchema.safeParse({
      capability: "text",
      model_id: "gpt-4.1-mini",
      profile_id: PROFILE_ID,
      provider_id: "openai-compatible",
    }).success).toBe(false);
  });

  it("accepts one bounded provider-managed Harness default with Agent planning", () => {
    const command = {
      managed_tools: {
        max_calls: 2,
        tools: ["web_search", "web_extractor"],
      },
      model_id: "qwen3.8-max",
      profile_id: PROFILE_ID,
    } as const;

    expect(providerAgentDefaultSetCommandSchema.parse(command)).toEqual(command);
    expect(providerAgentDefaultSetCommandSchema.safeParse({
      ...command,
      managed_tools: { max_calls: 2, tools: ["web_search", "web_search"] },
    }).success).toBe(false);
    expect(providerAgentDefaultSetCommandSchema.safeParse({
      ...command,
      managed_tools: { max_calls: 9, tools: ["web_search"] },
    }).success).toBe(false);
  });
});

import { describe, expect, it } from "vitest";

import {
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
      template_id: "openai-compatible",
    })).toEqual({ alias: "Production", template_id: "openai-compatible" });
    expect(providerProfileRemoveCommandSchema.parse({ profile_id: PROFILE_ID }))
      .toEqual({ profile_id: PROFILE_ID });

    expect(providerProfileCreateCommandSchema.safeParse({
      adapter: { id: "attacker", version: "1.0.0" },
      template_id: "openai-compatible",
    }).success).toBe(false);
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
});

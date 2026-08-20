import { describe, expect, it } from "vitest";

import {
  capabilitySelectionSchema,
  exactCapabilitySelectionSchema,
  resolveLegacyCapabilitySelection,
} from "@onepix/application";

const PROFILE_ID = "provider_profile_01j00000000000000000000000";

function snapshotWithProfiles(
  profiles: readonly {
    readonly enabled: boolean;
    readonly profile_id: string;
    readonly provider_id: string;
    readonly verified: boolean;
  }[],
) {
  return {
    profiles: profiles.map((profile) => ({
      enabled: profile.enabled,
      models: [{
        capabilities: ["text"],
        model_id: "gpt-compatible",
        verified: profile.verified,
      }],
      profile_id: profile.profile_id,
      provider_id: profile.provider_id,
    })),
  };
}

describe("capability selection compatibility", () => {
  it("promotes exact profile identity to the public capability contract", () => {
    const legacy = {
      model_id: "gpt-compatible",
      provider_id: "openai-compatible",
    };
    const exact = { ...legacy, profile_id: PROFILE_ID };

    expect(capabilitySelectionSchema.safeParse(legacy).success).toBe(false);
    expect(capabilitySelectionSchema.parse(exact)).toEqual(exact);
    expect(exactCapabilitySelectionSchema.safeParse(legacy).success).toBe(false);
    expect(exactCapabilitySelectionSchema).toBe(capabilitySelectionSchema);
  });

  it("resolves one enabled verified legacy profile to a frozen exact selection", () => {
    const resolved = resolveLegacyCapabilitySelection(
      { model_id: "gpt-compatible", provider_id: "openai-compatible" },
      snapshotWithProfiles([
        {
          enabled: false,
          profile_id: "provider_profile_01j00000000000000000000001",
          provider_id: "openai-compatible",
          verified: true,
        },
        {
          enabled: true,
          profile_id: "provider_profile_01j00000000000000000000002",
          provider_id: "openai-compatible",
          verified: false,
        },
        {
          enabled: true,
          profile_id: PROFILE_ID,
          provider_id: "openai-compatible",
          verified: true,
        },
      ]),
      "text",
    );

    expect(resolved).toEqual({
      model_id: "gpt-compatible",
      profile_id: PROFILE_ID,
      provider_id: "openai-compatible",
    });
    expect(Object.isFrozen(resolved)).toBe(true);
  });

  it("preserves a workflow identity while resolving the exact profile", () => {
    const snapshot = {
      profiles: [{
        enabled: true,
        models: [{ capabilities: ["workflow"], model_id: "workflow-runtime", verified: true }],
        profile_id: PROFILE_ID,
        provider_id: "comfyui.local",
      }],
    };

    expect(resolveLegacyCapabilitySelection({
      model_id: "workflow-runtime",
      provider_id: "comfyui.local",
      workflow_id: "image-flux",
    }, snapshot, "workflow")).toEqual({
      model_id: "workflow-runtime",
      profile_id: PROFILE_ID,
      provider_id: "comfyui.local",
      workflow_id: "image-flux",
    });
  });

  it.each(["image", "speech", "video"] as const)(
    "resolves a legacy %s workflow through the workflow runtime capability",
    (capability) => {
      const snapshot = {
        profiles: [{
          enabled: true,
          models: [{
            capabilities: ["workflow"],
            model_id: "workflow-runtime",
            verified: true,
          }],
          profile_id: PROFILE_ID,
          provider_id: "runninghub",
        }],
      };

      expect(resolveLegacyCapabilitySelection({
        model_id: "workflow-runtime",
        provider_id: "runninghub",
        workflow_id: `${capability}-workflow`,
      }, snapshot, capability)).toMatchObject({
        profile_id: PROFILE_ID,
        workflow_id: `${capability}-workflow`,
      });
    },
  );

  it("fails closed when no enabled verified legacy profile matches", () => {
    expect(() => resolveLegacyCapabilitySelection(
      { model_id: "gpt-compatible", provider_id: "openai-compatible" },
      snapshotWithProfiles([]),
      "text",
    )).toThrowError(/UNRESOLVED_LEGACY_SELECTION/u);
  });

  it("fails closed when a legacy selection matches two profiles", () => {
    expect(() => resolveLegacyCapabilitySelection(
      { model_id: "gpt-compatible", provider_id: "openai-compatible" },
      snapshotWithProfiles([
        {
          enabled: true,
          profile_id: PROFILE_ID,
          provider_id: "openai-compatible",
          verified: true,
        },
        {
          enabled: true,
          profile_id: "provider_profile_01j00000000000000000000001",
          provider_id: "openai-compatible",
          verified: true,
        },
      ]),
      "text",
    )).toThrowError(/AMBIGUOUS_LEGACY_SELECTION/u);
  });
});

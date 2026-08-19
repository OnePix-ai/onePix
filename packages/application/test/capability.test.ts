import { describe, expect, it } from "vitest";

import { capabilitySelectionSchema } from "@onepix/application";

describe("capability selection contract", () => {
  it("accepts bounded provider-neutral model and workflow identifiers", () => {
    expect(capabilitySelectionSchema.parse({
      model_id: "flux-1-dev",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "runninghub",
      workflow_id: "image-to-video/v1",
    })).toEqual({
      model_id: "flux-1-dev",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "runninghub",
      workflow_id: "image-to-video/v1",
    });
  });

  it("rejects invalid provider identities and provider SDK fields", () => {
    expect(() => capabilitySelectionSchema.parse({
      model_id: "flux-1-dev",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "RunningHub",
    })).toThrow();
    expect(() => capabilitySelectionSchema.parse({
      model_id: "flux-1-dev",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "runninghub",
      apiKey: "must-not-cross",
    })).toThrow();
  });
});

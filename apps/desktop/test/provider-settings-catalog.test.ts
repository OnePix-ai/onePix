import { describe, expect, it } from "vitest";

import type { ProviderProfileId } from "@onepix/model-ports";
import {
  createProfileFromTemplate,
  createTokenPlanVideoBindings,
  listTokenPlanReviewedModelDescriptors,
  tokenPlanVideoParameterValidator,
} from "@onepix/provider-adapters";

import {
  loadProviderSettingsCatalog,
} from "../src/main/provider-settings-catalog.js";

const PROFILE_A =
  "provider_profile_01j00000000000000000000000" as ProviderProfileId;
describe("loadProviderSettingsCatalog", () => {
  it.each([1, 2, 3])("rejects legacy version %s without migration", (version) => {
    expect(() => loadProviderSettingsCatalog({
      defaults: {},
      profiles: [],
      revision: 7,
      schema_version: version,
    })).toThrow();
  });

  it("returns strict version-5 settings unchanged", () => {
    const body = {
      agent_defaults: {},
      defaults: {},
      profiles: [createProfileFromTemplate({
        alias: "Production",
        profile_id: PROFILE_A,
        template_id: "openai-compatible",
      })],
      revision: 7,
      schema_version: 6,
    } as const;

    const loaded = loadProviderSettingsCatalog(body);

    expect(loaded).toEqual(body);
    expect(Object.isFrozen(loaded)).toBe(true);
  });

  it("refreshes saved Token Plan media schemas before registering the current snapshot", () => {
    const models = listTokenPlanReviewedModelDescriptors();
    const staleSchema = tokenPlanVideoParameterValidator("happyhorse-1.1-t2v")
      .parameters.parameter_schema;
    const profile = {
      ...createProfileFromTemplate({
        alias: "Saved production",
        profile_id: PROFILE_A,
        template_id: "aliyun-token-plan-personal",
      }),
      models: models.map(model => model.capabilities.includes("video")
        ? { ...model, parameter_schema: staleSchema }
        : model),
    };
    const body = {
      agent_defaults: {},
      defaults: {},
      profiles: [profile],
      revision: 17,
      schema_version: 6,
    } as const;

    const loaded = loadProviderSettingsCatalog(body);
    const current = loaded.profiles[0]!;
    expect(() => createTokenPlanVideoBindings(current)).not.toThrow();
    expect(current).toEqual({ ...profile, models });
    expect(loaded).toEqual({ ...body, profiles: [{ ...profile, models }] });
    expect(loadProviderSettingsCatalog(loaded)).toEqual(loaded);
    expect(profile.models.find(model => model.model_id === "happyhorse-1.1-i2v")
      ?.parameter_schema).toEqual(staleSchema);
  });


});

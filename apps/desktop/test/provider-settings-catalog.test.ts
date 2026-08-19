import { describe, expect, it } from "vitest";

import type { ProviderProfileId } from "@onepix/model-ports";
import { createProfileFromTemplate } from "@onepix/provider-adapters";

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

  it("returns strict version-4 settings unchanged without a migration write", () => {
    const body = {
      defaults: {},
      profiles: [createProfileFromTemplate({
        alias: "Production",
        profile_id: PROFILE_A,
        template_id: "openai-compatible",
      })],
      revision: 7,
      schema_version: 4,
    } as const;

    const loaded = loadProviderSettingsCatalog(body);

    expect(loaded).toEqual(body);
    expect(Object.isFrozen(loaded)).toBe(true);
  });
});

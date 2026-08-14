import { describe, expect, it } from "vitest";

import type {
  ProviderProfileId,
  SafeProviderProfileV4,
} from "@onepix/model-ports";
import { createProfileFromTemplate } from "@onepix/provider-adapters";

import {
  loadProviderSettingsCatalog,
} from "../src/main/provider-settings-catalog.js";

const PROFILE_A =
  "provider_profile_01j00000000000000000000000" as ProviderProfileId;
const PROFILE_B =
  "provider_profile_01j00000000000000000000001" as ProviderProfileId;

function legacyProfile(
  profile: SafeProviderProfileV4,
  displayName: string,
): Record<string, unknown> {
  const {
    alias: _alias,
    config: _config,
    template_id: _templateId,
    template_version: _templateVersion,
    ...legacy
  } = profile;
  return { ...legacy, display_name: displayName };
}

describe("loadProviderSettingsCatalog", () => {
  it("injects the repository migration catalog for legacy settings", () => {
    const first = createProfileFromTemplate({
      alias: "unused",
      profile_id: PROFILE_A,
      template_id: "openai-compatible",
    });
    const second = createProfileFromTemplate({
      alias: "unused",
      profile_id: PROFILE_B,
      template_id: "openai-compatible",
    });

    const loaded = loadProviderSettingsCatalog({
      defaults: {},
      profiles: [
        legacyProfile(first, "Production"),
        legacyProfile(second, "Production"),
      ],
      revision: 7,
      schema_version: 3,
    });

    expect(loaded.changed).toBe(true);
    expect(loaded.body).toMatchObject({
      defaults: {},
      profiles: [{
        alias: "Production",
        display_name: "OpenAI-compatible Text",
        profile_id: PROFILE_A,
        template_id: "openai-compatible",
        template_version: 1,
      }, {
        alias: "OpenAI-compatible Text 1",
        display_name: "OpenAI-compatible Text",
        profile_id: PROFILE_B,
        template_id: "openai-compatible",
        template_version: 1,
      }],
      revision: 7,
      schema_version: 4,
    });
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

    expect(loaded).toEqual({ body, changed: false });
  });
});

import { describe, expect, it } from "vitest";

import type {
  ProviderProfileId,
  ProviderProfileV3,
  SafeProviderProfile,
  SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  providerProfileDraftSchema,
  safeProviderProfileSchema,
} from "@onepix/model-ports";

import {
  assertProfileMatchesTemplate,
  createDashScopeBindings,
  createKlingBindings,
  createOpenAiImageBindings,
  createProfileFromTemplate,
  createVolcengineArkBindings,
  listProviderTemplates,
  providerSnapshotMigrationCatalog,
  providerTemplateById,
} from "../src/index.js";

const PROFILE_A =
  "provider_profile_01j00000000000000000000000" as ProviderProfileId;
const PROFILE_B =
  "provider_profile_01j00000000000000000000001" as ProviderProfileId;

function legacyProfile(profile: SafeProviderProfileV4): ProviderProfileV3 {
  const {
    alias: _alias,
    config: _config,
    template_id: _templateId,
    template_version: _templateVersion,
    ...legacy
  } = profile;
  return providerProfileDraftSchema.required({ profile_id: true })
    .parse(legacy) as ProviderProfileV3;
}

function adapterProfile(profile: SafeProviderProfileV4): SafeProviderProfile {
  return safeProviderProfileSchema.parse(
    legacyProfile(profile),
  ) as SafeProviderProfile;
}

describe("provider template catalog", () => {
  it("lists the existing provider types without creating disabled profiles", () => {
    expect(listProviderTemplates().map(({ template_id }) => template_id)).toEqual([
      "comfyui-local",
      "dashscope-media",
      "edge-speech",
      "kling-video",
      "openai-compatible",
      "openai-image",
      "runninghub",
      "volcengine-ark-media",
    ]);
  });

  it("pins the shipped adapter, provider, endpoint, credential, limits, and models", () => {
    expect(listProviderTemplates().map((template) => ({
      adapter: template.profile_defaults.adapter,
      credential_kind: template.profile_defaults.credential_kind,
      endpoint: template.profile_defaults.endpoint,
      limits: template.profile_defaults.limits,
      models: template.profile_defaults.models.map((model) => ({
        capabilities: model.capabilities,
        model_id: model.model_id,
        provider_id: model.provider_id,
        verified: model.verified,
        version: model.version,
      })),
      provider_id: template.provider_id,
      result_origins: template.profile_defaults.result_origins,
      template_id: template.template_id,
    }))).toMatchSnapshot();
  });

  it("returns sorted deeply immutable safe template metadata", () => {
    const templates = listProviderTemplates();
    const openAi = providerTemplateById("openai-compatible");

    expect(Object.isFrozen(templates)).toBe(true);
    expect(Object.isFrozen(openAi)).toBe(true);
    expect(Object.isFrozen(openAi.profile_defaults)).toBe(true);
    expect(Object.isFrozen(openAi.profile_defaults.models)).toBe(true);
    expect(Object.isFrozen(openAi.profile_defaults.models[0]?.parameter_schema))
      .toBe(true);
    expect(openAi).not.toHaveProperty("config");
    expect(openAi.profile_defaults).not.toHaveProperty("credential_ref");
    expect(JSON.stringify(openAi)).not.toMatch(
      /api[_-]?key|authorization|credential_ref|password|secret/i,
    );
    expect(() => providerTemplateById("missing-template")).toThrowError(
      new TypeError("Unknown provider template"),
    );
  });

  it("creates two independent profiles from one template", () => {
    const firstInput = {
      alias: "  Production  ",
      profile_id: PROFILE_A,
      template_id: "openai-compatible",
    } as const;
    const secondInput = {
      alias: "Staging",
      profile_id: PROFILE_B,
      template_id: "openai-compatible",
    } as const;

    const first = createProfileFromTemplate(firstInput);
    const second = createProfileFromTemplate(secondInput);

    expect(first.alias).toBe("Production");
    expect(first.provider_id).toBe(second.provider_id);
    expect(first.profile_id).not.toBe(second.profile_id);
    expect(first.models).not.toBe(second.models);
    expect(first.config).not.toBe(second.config);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.models[0]?.parameter_schema)).toBe(true);
    expect(Object.isFrozen(firstInput)).toBe(false);
    expect(Object.isFrozen(secondInput)).toBe(false);
  });

  it("reuses the exact shipped direct-media model and parameter catalogs", () => {
    const profile = (templateId: string, suffix: number) =>
      adapterProfile(createProfileFromTemplate({
        alias: `Profile ${suffix}`,
        profile_id: `provider_profile_01j0000000000000000000000${suffix}`,
        template_id: templateId,
      }));

    expect(createDashScopeBindings(profile("dashscope-media", 1))).toHaveLength(9);
    expect(createOpenAiImageBindings(profile("openai-image", 2))).toHaveLength(1);
    expect(createVolcengineArkBindings(profile("volcengine-ark-media", 3)))
      .toHaveLength(2);
    expect(createKlingBindings(profile("kling-video", 4))).toHaveLength(1);
  });

  it("clones, freezes, and rejects profiles that do not match template identity", () => {
    const created = createProfileFromTemplate({
      alias: "Production",
      profile_id: PROFILE_A,
      template_id: "openai-compatible",
    });
    const callerOwned = JSON.parse(JSON.stringify(created)) as SafeProviderProfileV4;

    const asserted = assertProfileMatchesTemplate(callerOwned);

    expect(asserted).toEqual(created);
    expect(asserted).not.toBe(callerOwned);
    expect(asserted.models).not.toBe(callerOwned.models);
    expect(Object.isFrozen(asserted)).toBe(true);
    expect(Object.isFrozen(callerOwned)).toBe(false);
    expect(() => assertProfileMatchesTemplate({
      ...callerOwned,
      template_version: callerOwned.template_version + 1,
    })).toThrowError(new TypeError("Provider profile does not match its template"));
    expect(() => assertProfileMatchesTemplate({
      ...callerOwned,
      credential_kind: "api-key",
    })).toThrowError(new TypeError("Provider profile does not match its template"));
  });

  it("maps every shipped legacy identity and rejects unknown or ambiguous identities", () => {
    for (const [index, template] of listProviderTemplates().entries()) {
      const profile = legacyProfile(createProfileFromTemplate({
        alias: `${template.display_name} ${index + 1}`,
        profile_id: `provider_profile_01j0000000000000000000000${index}` as ProviderProfileId,
        template_id: template.template_id,
      }));
      expect(providerSnapshotMigrationCatalog.resolve(profile)).toEqual({
        display_name: template.display_name,
        template_id: template.template_id,
        template_version: template.template_version,
      });
    }

    const openAi = legacyProfile(createProfileFromTemplate({
      alias: "Production",
      profile_id: PROFILE_A,
      template_id: "openai-compatible",
    }));
    expect(() => providerSnapshotMigrationCatalog.resolve({
      ...openAi,
      adapter: { id: "unknown-adapter", version: "1.0.0" },
      models: openAi.models.map((model) => ({
        ...model,
        adapter: { id: "unknown-adapter", version: "1.0.0" },
      })),
    })).toThrowError(new TypeError("Unknown legacy provider identity"));
    expect(() => providerSnapshotMigrationCatalog.resolve({
      ...openAi,
      adapter: { id: "openai-image", version: "1.0.0" },
      models: openAi.models.map((model) => ({
        ...model,
        adapter: { id: "openai-image", version: "1.0.0" },
      })),
    })).toThrowError(new TypeError("Ambiguous legacy provider identity"));
  });
});

import { describe, expect, it } from "vitest";
import {
  createProfileFromTemplate,
  createProviderConfigSnapshot,
  listTokenPlanReviewedModelDescriptors,
  modelCapabilityFingerprint,
  providerTemplateById,
} from "@onepix/provider-adapters";
import type { ProviderProfileId } from "@onepix/model-ports";

import {
  createE2eRendererCapabilityCatalog,
  projectRendererCapabilityCatalog,
} from
  "../src/main/provider-capability-catalog.js";

const PROFILE_A = "provider_profile_01j00000000000000000000000" as ProviderProfileId;
const PROFILE_B = "provider_profile_01j00000000000000000000001" as ProviderProfileId;

function enabledProfile(profile_id: ProviderProfileId, alias: string) {
  const profile = createProfileFromTemplate({
    alias,
    profile_id,
    template_id: "openai-compatible",
  });
  return {
    ...profile,
    credential_ref: `credential_${profile_id.slice("provider_profile_".length)}`,
    enabled: true,
    models: profile.models.map((model) => ({ ...model, verified: true })),
  };
}

describe("projectRendererCapabilityCatalog", () => {
  it("projects structured support only from evidence bound to the exact execution configuration", () => {
    const original = enabledProfile(PROFILE_A, "JSON capability");
    const base = original.models[0]!;
    const provenModel = { ...base, model_id: "arbitrary-supported", output_modalities: ["text" as const] };
    const proof = { schema_version: 1 as const, feature: "json_object" as const, state: "supported" as const, source: "probe" as const,
      execution_fingerprint: modelCapabilityFingerprint(original, provenModel), observed_at: "2026-10-22T00:00:00.000Z", reason: "verified-json-object" as const };
    const profile = { ...original, models: [
      { ...base, model_id: "text-only", output_modalities: ["text" as const] },
      { ...base, model_id: "json-hint", output_modalities: ["text" as const, "json" as const] },
      { ...provenModel, capability_observations: [proof] },
    ] };
    const snapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 1, defaults: {}, agent_defaults: {}, profiles: [profile] });
    const catalog = projectRendererCapabilityCatalog(snapshot, []);
    expect(catalog.entries.find(entry => entry.model_id === "text-only")).toMatchObject({ planning_capability: "unknown", supports_structured_json: false });
    expect(catalog.entries.find(entry => entry.model_id === "json-hint")).toMatchObject({ planning_capability: "unknown", supports_structured_json: false });
    expect(catalog.entries.find(entry => entry.model_id === "arbitrary-supported")).toMatchObject({ planning_capability: "supported", supports_structured_json: true });
    const changed = createProviderConfigSnapshot({ schema_version: 6, revision: 2, defaults: {}, agent_defaults: {}, profiles: [{ ...profile, credential_ref: `credential_${"c".repeat(26)}` }] });
    expect(projectRendererCapabilityCatalog(changed, []).entries.find(entry => entry.model_id === "arbitrary-supported")).toMatchObject({ planning_capability: "unknown", supports_structured_json: false });
  });

  it("keeps reviewed offline capabilities exact and renderer-safe", () => {
    const catalog = createE2eRendererCapabilityCatalog();

    expect(catalog.entries).toHaveLength(11);
    expect(new Set(catalog.entries.map(({ profile_id }) => profile_id))).toEqual(
      new Set([
        "provider_profile_00000000000000000000000000",
        "provider_profile_00000000000000000000000001",
        "provider_profile_00000000000000000000000002",
        "provider_profile_00000000000000000000000003",
        "provider_profile_00000000000000000000000004",
        "provider_profile_00000000000000000000000005",
      ]),
    );
    expect(catalog.entries.filter(({ capability, model_id, provider_id }) =>
      capability === "text" &&
      model_id === "fixture" &&
      provider_id === "deterministic"
    ).map(({ alias, profile_id }) => ({ alias, profile_id }))).toEqual([
      {
        alias: "Production",
        profile_id: "provider_profile_00000000000000000000000000",
      },
      {
        alias: "Staging",
        profile_id: "provider_profile_00000000000000000000000005",
      },
    ]);
    expect(catalog.defaults.text).toEqual({
      model_id: "fixture",
      profile_id: "provider_profile_00000000000000000000000000",
      provider_id: "deterministic",
    });
    expect(JSON.stringify(catalog)).not.toMatch(
      /credential|config|endpoint|limits|origin|snapshot|result|path|secret|token/iu,
    );
    expect(Object.isFrozen(catalog)).toBe(true);
    expect(Object.isFrozen(catalog.entries)).toBe(true);
  });

  it("adds enabled named profiles to the offline E2E catalog without exposing settings", () => {
    const created = createProfileFromTemplate({
      alias: "Named Local Text",
      profile_id: PROFILE_A,
      template_id: "ollama",
    });
    const model = {
      ...created.models[0]!,
      model_id: "ollama-e2e-model",
      verified: true,
    };
    const profile = {
      ...created,
      enabled: true,
      endpoint: {
        kind: "local-http" as const,
        origin: "http://127.0.0.1:11434",
        proxy: null,
      },
      models: [model],
    };
    const snapshot = createProviderConfigSnapshot({
      defaults: {
        text: {
          model_id: model.model_id,
          profile_id: profile.profile_id,
          provider_id: profile.provider_id,
        },
      },
      profiles: [profile],
      revision: 1,
      agent_defaults: {},
      schema_version: 6,
    });

    const catalog = createE2eRendererCapabilityCatalog(snapshot);

    expect(catalog.entries).toContainEqual({
      alias: "Named Local Text",
      capability: "text",
      enabled: true,
      model_display_name: "ollama-e2e-model",
      model_id: "ollama-e2e-model",
      supports_structured_json: false,
      planning_capability: "unknown",
      profile_id: PROFILE_A,
      provider_display_name: "Ollama",
      provider_id: "ollama",
      verified: true,
    });
    expect(catalog.defaults.text).toEqual(snapshot.defaults.text);
    expect(JSON.stringify(catalog)).not.toMatch(
      /credential|config|endpoint|limits|origin|snapshot|result|path|secret|token/iu,
    );
  });

  it("projects direct transcription and speech defaults with their exact entries", () => {
    const created = createProfileFromTemplate({
      alias: "Token Plan",
      profile_id: PROFILE_A,
      template_id: "aliyun-token-plan-personal",
    });
    const models = listTokenPlanReviewedModelDescriptors().filter((model) =>
      model.capabilities.includes("transcription") ||
      model.capabilities.includes("speech")
    );
    const profile = {
      ...created,
      credential_ref: `credential_${PROFILE_A.slice("provider_profile_".length)}`,
      enabled: true,
      models,
    };
    const snapshot = createProviderConfigSnapshot({
      agent_defaults: {},
      defaults: {
        "speech": {
          model_id: "qwen-audio-3.0-tts-plus",
          profile_id: profile.profile_id,
          provider_id: profile.provider_id,
        },
        transcription: {
          model_id: "qwen-audio-3.0-asr-flash",
          profile_id: profile.profile_id,
          provider_id: profile.provider_id,
        },
      },
      profiles: [profile],
      revision: 5,
      schema_version: 6,
    });

    expect(projectRendererCapabilityCatalog(snapshot, [])).toMatchObject({
      defaults: snapshot.defaults,
      entries: expect.arrayContaining([
        expect.objectContaining({
          capability: "speech",
          model_id: "qwen-audio-3.0-tts-plus",
          profile_id: PROFILE_A,
        }),
        expect.objectContaining({
          capability: "transcription",
          model_id: "qwen-audio-3.0-asr-flash",
          profile_id: PROFILE_A,
        }),
      ]),
    });
  });

  it("projects duplicate provider instances and exact defaults without settings authority", () => {
    const first = enabledProfile(PROFILE_A, "Production");
    const second = enabledProfile(PROFILE_B, "Staging");
    const selection = {
      model_id: first.models[0]!.model_id,
      profile_id: PROFILE_B,
      provider_id: first.provider_id,
    };
    const snapshot = createProviderConfigSnapshot({
      defaults: { text: selection },
      profiles: [first, second],
      revision: 2,
      agent_defaults: {},
      schema_version: 6,
    });

    const projected = projectRendererCapabilityCatalog(snapshot, []);

    expect(projected).toEqual({
      defaults: { text: selection },
      entries: [{
        alias: "Production",
        capability: "text",
        enabled: true,
        model_display_name: "gpt-4.1-mini",
        model_id: "gpt-4.1-mini",
        supports_structured_json: false,
        planning_capability: "unknown",
        profile_id: PROFILE_A,
        provider_display_name: "OpenAI-compatible Text",
        provider_id: "openai-compatible",
        verified: true,
      }, {
        alias: "Staging",
        capability: "text",
        enabled: true,
        model_display_name: "gpt-4.1-mini",
        model_id: "gpt-4.1-mini",
        supports_structured_json: false,
        planning_capability: "unknown",
        profile_id: PROFILE_B,
        provider_display_name: "OpenAI-compatible Text",
        provider_id: "openai-compatible",
        verified: true,
      }],
    });
    expect(JSON.stringify(projected)).not.toMatch(
      /credential|config|endpoint|limits|origin|snapshot|result|private|secret|token/i,
    );
  });

  it("marks only direct TTS speech entries as profile-scoped voice catalogs", () => {
    const created = createProfileFromTemplate({
      alias: "Narration",
      profile_id: PROFILE_A,
      template_id: "xiaomi-mimo-tts",
    });
    const profile = {
      ...created,
      credential_ref: `credential_${PROFILE_A.slice("provider_profile_".length)}`,
      enabled: true,
    };
    const snapshot = createProviderConfigSnapshot({
      defaults: {},
      profiles: [profile],
      revision: 3,
      agent_defaults: {},
      schema_version: 6,
    });

    expect(projectRendererCapabilityCatalog(snapshot, []).entries).toEqual([
      expect.objectContaining({
        capability: "speech",
        profile_id: PROFILE_A,
        voice_catalog: "profile-scoped",
      }),
    ]);
  });

  it("publishes the fixed Token Plan speech authority to task creation", () => {
    const created = createProfileFromTemplate({
      alias: "Token Plan",
      profile_id: PROFILE_A,
      template_id: "aliyun-token-plan-personal",
    });
    const speechModel = listTokenPlanReviewedModelDescriptors().find((model) =>
      model.model_id === "qwen-audio-3.0-tts-plus"
    )!;
    const profile = {
      ...created,
      credential_ref: `credential_${PROFILE_A.slice("provider_profile_".length)}`,
      enabled: true,
      models: [{ ...speechModel, verified: true }],
    };
    const snapshot = createProviderConfigSnapshot({
      agent_defaults: {},
      defaults: {},
      profiles: [profile],
      revision: 4,
      schema_version: 6,
    });

    expect(projectRendererCapabilityCatalog(snapshot, []).entries).toEqual([
      expect.objectContaining({
        capability: "speech",
        model_id: "qwen-audio-3.0-tts-plus",
        profile_id: PROFILE_A,
        speech_speed: { default: 1, maximum: 1, minimum: 1 },
        voice_catalog: "profile-scoped",
      }),
    ]);
  });

  it("keeps Bailian voice selection scoped and adjustable alongside the same Token Plan model ID", () => {
    const modelId = "qwen-audio-3.0-tts-plus";
    const profiles = [
      createProfileFromTemplate({ alias: "Bailian", profile_id: PROFILE_A, template_id: "dashscope-media" }),
      createProfileFromTemplate({ alias: "Token Plan", profile_id: PROFILE_B, template_id: "aliyun-token-plan-personal" }),
    ].map(profile => ({
      ...profile,
      enabled: true,
      credential_ref: `credential_${profile.profile_id.slice("provider_profile_".length)}`,
      endpoint: profile.provider_id === "dashscope"
        ? { kind: "https" as const, origin: "https://ws-audio.cn-beijing.maas.aliyuncs.com", proxy: null }
        : profile.endpoint,
      models: (profile.provider_id === "dashscope" ? profile.models : listTokenPlanReviewedModelDescriptors())
        .filter(model => model.model_id === modelId),
    }));
    const snapshot = createProviderConfigSnapshot({
      agent_defaults: {}, profiles, revision: 5, schema_version: 6,
      defaults: { speech: { model_id: modelId, profile_id: PROFILE_A, provider_id: "dashscope" } },
    });
    const { entries, defaults } = projectRendererCapabilityCatalog(snapshot, []);
    expect(defaults.speech).toEqual(snapshot.defaults.speech);
    expect(entries).toHaveLength(2);
    expect(entries.find(entry => entry.profile_id === PROFILE_A)).toMatchObject({
      model_id: modelId, capability: "speech", voice_catalog: "profile-scoped",
    });
    expect(entries.find(entry => entry.profile_id === PROFILE_A)?.speech_speed).toBeUndefined();
    expect(entries.find(entry => entry.profile_id === PROFILE_B)?.speech_speed).toEqual({ default: 1, maximum: 1, minimum: 1 });
  });

  it("omits Agent-only profiles and defaults from the Renderer projection", () => {
    const profile = enabledProfile(PROFILE_A, "Agent only");
    const selection = {
      model_id: profile.models[0]!.model_id,
      profile_id: profile.profile_id,
      provider_id: profile.provider_id,
    };
    const snapshot = createProviderConfigSnapshot({
      agent_defaults: { planning: selection },
      defaults: { text: selection },
      profiles: [profile],
      revision: 4,
      schema_version: 6,
    });
    const projected = projectRendererCapabilityCatalog(
      snapshot,
      [],
      () => ({
        ...providerTemplateById("openai-compatible"),
        invocation_scopes: ["agent-interactive"],
      }),
    );

    expect(projected).toEqual({ defaults: {}, entries: [] });
  });
});

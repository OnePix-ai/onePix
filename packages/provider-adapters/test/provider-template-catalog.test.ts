import { describe, expect, it } from "vitest";

import type {
  ProviderProfileId,

  ProviderTemplate,
  SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  cloneRendererSafeMetadataValue,


  safeProviderProfileV4Schema,
} from "@onepix/model-ports";

import {
  assertProfileMatchesProviderTemplate,
  assertProfileMatchesTemplate,
  createDashScopeBindings,
  createKlingBindings,
  createOpenAiImageBindings,
  createProfileFromProviderTemplate,
  createProfileFromTemplate,
  createVolcengineArkBindings,
  listProviderTemplates,

  providerTemplateById,
} from "../src/index.js";

const PROFILE_A =
  "provider_profile_01j00000000000000000000000" as ProviderProfileId;
const PROFILE_B =
  "provider_profile_01j00000000000000000000001" as ProviderProfileId;


function adapterProfile(profile: SafeProviderProfileV4): SafeProviderProfileV4 {
  return safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
}


describe("provider template catalog", () => {
  it("lists the existing provider types without creating disabled profiles", () => {
    expect(listProviderTemplates().map(({ template_id }) => template_id)).toEqual([
      "aihubmix",
      "aimlapi",
      "alibaba-qwen",
      "aliyun-token-plan-personal",
      "azure-ai-speech",
      "azure-openai",
      "chatterbox-local",
      "cloudflare-workers-ai",
      "comfyui-local",
      "dashscope-media",
      "deepseek",
      "edge-speech",
      "elevenlabs",
      "evolink",
      "google-gemini",
      "google-gemini-tts",
      "groq",
      "kling-video",
      "litellm-proxy",
      "minimax",
      "minimax-tts",
      "modelscope",
      "moonshot",
      "ollama",
      "oneapi",
      "openai",
      "openai-compatible",
      "openai-image",
      "pollinations",
      "runninghub",
      "siliconflow-speech",
      "volcengine-ark",
      "volcengine-ark-media",
      "xai",
      "xiaomi-mimo",
      "xiaomi-mimo-tts",
    ]);
  });

  it("keeps every shipped template eligible for the Renderer-safe projection", () => {
    for (const template of listProviderTemplates()) {
      expect(template.invocation_scopes).toEqual([
        "agent-interactive",
        "direct",
      ]);
      expect(cloneRendererSafeMetadataValue(template), template.template_id)
        .toBeDefined();
    }
  });

  it("pins the shipped adapter, provider, endpoint, credential, limits, and models", () => {
    expect(listProviderTemplates().map((template) => ({
      adapter: template.profile_defaults.adapter,
      credential_kind: template.profile_defaults.credential_kind,
      endpoint: template.profile_defaults.endpoint,
      invocation_scopes: template.invocation_scopes,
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

  it("accepts only complete declared config and limit deviations", () => {
    const template: ProviderTemplate = {
      ...providerTemplateById("openai-compatible"),
      editable_fields: [
        { kind: "single-line", minimum: 1, name: "region" },
        { default: 7, kind: "integer", maximum: 10, minimum: 0, name: "seed" },
        { kind: "integer", maximum: 8, minimum: 1, name: "concurrency" },
      ],
    };
    const base = createProfileFromProviderTemplate({
      alias: "Production",
      profile_id: PROFILE_A,
      template_id: template.template_id,
    }, template);
    const candidate: SafeProviderProfileV4 = {
      ...base,
      config: { region: "east", seed: 9 },
      limits: { ...base.limits, concurrency: 4 },
    };

    expect(assertProfileMatchesProviderTemplate(candidate, template)).toEqual(candidate);
    expect(() => assertProfileMatchesProviderTemplate({
      ...candidate,
      config: { region: "east" },
    }, template)).toThrow("Provider profile does not match its template");
    expect(() => assertProfileMatchesProviderTemplate({
      ...candidate,
      config: { ...candidate.config, undeclared: "closed" },
    }, template)).toThrow("Provider profile does not match its template");
    expect(() => assertProfileMatchesProviderTemplate({
      ...candidate,
      limits: { ...candidate.limits, max_attempts: 4 },
    }, template)).toThrow("Provider profile does not match its template");
  });

  it("rejects one-field tampering across every template-controlled profile field", () => {
    const canonical = createProfileFromTemplate({
      alias: "Production",
      profile_id: PROFILE_A,
      template_id: "dashscope-media",
    });
    const firstModel = canonical.models[0]!;
    const tampering: ReadonlyArray<readonly [
      string,
      (profile: SafeProviderProfileV4) => SafeProviderProfileV4,
    ]> = [
      ["adapter identity", (profile) => ({
        ...profile,
        adapter: { id: "tampered-adapter", version: "1.0.0" },
        models: profile.models.map((model) => ({
          ...model,
          adapter: { id: "tampered-adapter", version: "1.0.0" },
        })),
      })],
      ["config", (profile) => ({ ...profile, config: { region: "tampered" } })],
      ["credential_kind", (profile) => ({ ...profile, credential_kind: "api-key" })],
      ["display_name", (profile) => ({ ...profile, display_name: "Tampered" })],
      ["endpoint.origin", (profile) => ({
        ...profile,
        endpoint: {
          kind: "https",
          origin: "https://tampered.example",
          proxy: null,
        },
      })],
      ["endpoint.proxy", (profile) => ({
        ...profile,
        endpoint: {
          kind: "https",
          origin: "https://dashscope.aliyuncs.com",
          proxy: { origin: "https://proxy.example" },
        },
      })],
      ["limits", (profile) => ({
        ...profile,
        limits: { ...profile.limits, concurrency: profile.limits.concurrency + 1 },
      })],
      ["models.length", (profile) => ({
        ...profile,
        models: [...profile.models, firstModel],
      })],
      ["models.capabilities", (profile) => ({
        ...profile,
        models: [{ ...firstModel, capabilities: ["text"] }, ...profile.models.slice(1)],
      })],
      ["models.input_modalities", (profile) => ({
        ...profile,
        models: [{ ...firstModel, input_modalities: ["text"] }, ...profile.models.slice(1)],
      })],
      ["models.model_id", (profile) => ({
        ...profile,
        models: [{ ...firstModel, model_id: "tampered-model" }, ...profile.models.slice(1)],
      })],
      ["models.output_modalities", (profile) => ({
        ...profile,
        models: [{ ...firstModel, output_modalities: ["json"] }, ...profile.models.slice(1)],
      })],
      ["models.parameter_schema", (profile) => ({
        ...profile,
        models: [{
          ...firstModel,
          parameter_schema: { injected: { type: "string" } },
        }, ...profile.models.slice(1)],
      })],
      ["models.verified", (profile) => ({
        ...profile,
        models: [{ ...firstModel, verified: !firstModel.verified }, ...profile.models.slice(1)],
      })],
      ["models.version", (profile) => ({
        ...profile,
        models: [{ ...firstModel, version: "tampered-version" }, ...profile.models.slice(1)],
      })],
      ["provider identity", (profile) => ({
        ...profile,
        models: profile.models.map((model) => ({
          ...model,
          provider_id: "tampered-provider",
        })),
        provider_id: "tampered-provider",
      })],
      ["result_origins", (profile) => ({
        ...profile,
        result_origins: ["https://tampered.example"],
      })],
      ["template_id", (profile) => ({ ...profile, template_id: "openai-image" })],
      ["template_version", (profile) => ({
        ...profile,
        template_version: profile.template_version + 1,
      })],
    ];

    for (const [field, tamper] of tampering) {
      const candidate = tamper(canonical);
      expect(
        safeProviderProfileV4Schema.safeParse(candidate).success,
        `${field} must remain schema-valid before template authority validation`,
      ).toBe(true);
      expect(
        () => assertProfileMatchesTemplate(candidate),
        field,
      ).toThrowError(new TypeError("Provider profile does not match its template"));
    }
  });

  it("preserves user state and only the template-declared endpoint and model edits", () => {
    const openAi = createProfileFromTemplate({
      alias: "Production",
      profile_id: PROFILE_A,
      template_id: "openai-compatible",
    });
    const editedOpenAi = assertProfileMatchesTemplate({
      ...openAi,
      alias: "Staging",
      credential_ref: "credential_01j00000000000000000000000",
      enabled: true,
      endpoint: {
        kind: "https",
        origin: "https://gateway.example",
        proxy: null,
      },
      models: [{ ...openAi.models[0]!, model_id: "deployment-model" }],
      profile_id: PROFILE_B,
      result_origins: ["https://gateway.example"],
    });
    const comfy = createProfileFromTemplate({
      alias: "Local",
      profile_id: PROFILE_A,
      template_id: "comfyui-local",
    });
    const editedComfy = assertProfileMatchesTemplate({
      ...comfy,
      enabled: true,
      endpoint: {
        kind: "comfyui-local",
        origin: "http://127.0.0.1:8288",
        progress: "websocket",
        proxy: null,
      },
    });

    expect(editedOpenAi).toMatchObject({
      alias: "Staging",
      enabled: true,
      endpoint: { origin: "https://gateway.example" },
      profile_id: PROFILE_B,
      result_origins: ["https://gateway.example"],
    });
    expect(editedOpenAi.models[0]?.model_id).toBe("deployment-model");
    expect(editedComfy.endpoint).toMatchObject({
      origin: "http://127.0.0.1:8288",
      progress: "websocket",
    });
  });


});

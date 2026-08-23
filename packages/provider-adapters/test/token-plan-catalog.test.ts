import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  createProfileFromTemplate,
  listTokenPlanModelBindings,
  providerTemplateById,
  TOKEN_PLAN_ADAPTER,
  TOKEN_PLAN_CHAT_BASE_PATH,
  TOKEN_PLAN_CREDENTIAL_PREFIX,
  TOKEN_PLAN_ORIGIN,
  tokenPlanModelBindingFor,
  tokenPlanPersonalCatalogSchema,
} from "../src/index.js";

const evidenceText = await readFile(
  new URL(
    "./fixtures/token-plan-personal-catalog-2026-08-23.json",
    import.meta.url,
  ),
  "utf8",
);
const evidence = tokenPlanPersonalCatalogSchema.parse(JSON.parse(evidenceText));

const TEXT_AND_VISION_MODEL_IDS = [
  "deepseek-v4-flash-0731",
  "deepseek-v4-pro",
  "deepseek-v4-pro-0813",
  "glm-5.2",
  "qwen3.6-flash",
  "qwen3.7-max",
  "qwen3.7-plus",
  "qwen3.8-max",
] as const;
const MEDIA_MODEL_IDS = [
  "happyhorse-1.1-i2v",
  "happyhorse-1.1-r2v",
  "happyhorse-1.1-t2v",
  "qwen-audio-3.0-tts-plus",
  "qwen-audio-3.0-asr-flash",
  "qwen-audio-3.0-realtime-plus",
  "qwen-image-3.0-pro",
  "wan2.7-image",
  "wan2.7-image-pro",
] as const;

describe("Token Plan Personal catalog", () => {
  it("parses the complete dated official evidence catalog", () => {
    expect(evidence.catalog_date).toBe("2026-08-23");
    expect(evidence.origin).toBe(TOKEN_PLAN_ORIGIN);
    expect(evidence.models).toHaveLength(17);
    expect(new Set(evidence.models.map(({ model_id }) => model_id)).size).toBe(17);
    expect(new Set(evidence.models.flatMap(({ capabilities }) => capabilities)))
      .toEqual(new Set([
        "image",
        "realtime-speech",
        "speech",
        "text",
        "transcription",
        "video",
        "vision",
      ]));
    expect(evidence.sources.every((source) =>
      source.startsWith("https://help.aliyun.com/zh/model-studio/")
    )).toBe(true);
  });

  it("publishes the reviewed text, vision, image, video, TTS, ASR, and realtime bindings", () => {
    const bindings = listTokenPlanModelBindings();

    expect(bindings.map(({ model_id }) => model_id)).toEqual(
      [...TEXT_AND_VISION_MODEL_IDS, ...MEDIA_MODEL_IDS].sort(),
    );
    expect(Object.isFrozen(bindings)).toBe(true);
    for (const binding of bindings) {
      if (binding.protocols.includes("chat-completions")) {
        expect(binding.base_path).toBe(TOKEN_PLAN_CHAT_BASE_PATH);
        expect(binding.chat_path).toBe("/chat/completions");
      } else {
        expect(binding.base_path).toBe("/api/v1");
        expect(binding.chat_path).toBeNull();
      }
      expect(Object.isFrozen(binding)).toBe(true);
      expect(evidence.models).toContainEqual({
        capabilities: binding.capabilities,
        harness_tools: binding.harness_tools,
        input_modalities: binding.input_modalities,
        model_id: binding.model_id,
        output_modalities: binding.output_modalities,
        protocols: binding.protocols,
      });
    }
  });

  it("ships a fixed Agent-only template for the subscription authority", () => {
    const template = providerTemplateById("aliyun-token-plan-personal");

    expect(template).toMatchObject({
      capabilities: [
        "text",
        "vision",
        "image",
        "video",
        "speech",
        "transcription",
        "realtime-speech",
      ],
      display_name: "Alibaba Cloud Model Studio Token Plan Personal",
      editable_fields: [],
      invocation_scopes: ["agent-interactive"],
      profile_defaults: {
        adapter: TOKEN_PLAN_ADAPTER,
        credential_kind: "bearer",
        enabled: false,
        endpoint: {
          kind: "https",
          origin: TOKEN_PLAN_ORIGIN,
          proxy: null,
        },
        result_origins: [
          "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com",
        ],
      },
      provider_id: "aliyun-token-plan",
      template_id: "aliyun-token-plan-personal",
      template_version: 1,
    });
    expect(template.profile_defaults.models.map(({ model_id }) => model_id))
      .toEqual([
        ...TEXT_AND_VISION_MODEL_IDS.slice(0, 4),
        "happyhorse-1.1-i2v",
        "happyhorse-1.1-r2v",
        "happyhorse-1.1-t2v",
        "qwen-audio-3.0-asr-flash",
        "qwen-audio-3.0-realtime-plus",
        "qwen-audio-3.0-tts-plus",
        "qwen-image-3.0-pro",
        ...TEXT_AND_VISION_MODEL_IDS.slice(4),
        "wan2.7-image",
        "wan2.7-image-pro",
      ]);
    expect(template.profile_defaults.models.find(({ model_id }) =>
      model_id === "qwen-audio-3.0-realtime-plus"
    )).toMatchObject({
      capabilities: ["realtime-speech"],
      verified: false,
    });
    expect(JSON.stringify(template)).not.toContain("sk-sp-");
    expect(Object.fromEntries(template.profile_defaults.models
      .filter(({ managed_tools }) => managed_tools !== undefined)
      .map(({ managed_tools, model_id }) => [model_id, managed_tools])))
      .toEqual({
        "qwen3.7-max": ["code_interpreter", "web_extractor", "web_search"],
        "qwen3.7-plus": [
          "code_interpreter",
          "image_search",
          "web_extractor",
          "web_search",
          "web_search_image",
        ],
        "qwen3.8-max": [
          "code_interpreter",
          "image_search",
          "web_extractor",
          "web_search",
          "web_search_image",
        ],
      });
  });

  it("creates a disabled immutable profile without editable authority", () => {
    const profile = createProfileFromTemplate({
      alias: "My Token Plan",
      profile_id: "provider_profile_01j00000000000000000000000",
      template_id: "aliyun-token-plan-personal",
    });

    expect(profile.endpoint.origin).toBe(TOKEN_PLAN_ORIGIN);
    expect(profile.adapter).toEqual(TOKEN_PLAN_ADAPTER);
    expect(profile.enabled).toBe(false);
    expect(profile.config).toEqual({});
    expect(Object.isFrozen(profile)).toBe(true);
  });

  it("keeps the credential format as validation metadata, never a template secret", () => {
    expect(TOKEN_PLAN_CREDENTIAL_PREFIX).toBe("sk-sp-");
    expect(tokenPlanModelBindingFor("qwen3.8-max").protocols).toEqual([
      "chat-completions",
      "responses",
    ]);
    expect(() => tokenPlanModelBindingFor("qwen3.8-max-preview"))
      .toThrowError(new TypeError("Unknown Token Plan model"));
  });
});

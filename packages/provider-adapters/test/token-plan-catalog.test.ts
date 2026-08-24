import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  createProfileFromTemplate,
  assertProfileMatchesTemplate,
  createTokenPlanImageBindings,
  createTokenPlanVisionBindings,
  listTokenPlanModelBindings,
  providerTemplateById,
  TOKEN_PLAN_ADAPTER,
  TOKEN_PLAN_CHAT_BASE_PATH,
  TOKEN_PLAN_ORIGIN,
  parseTokenPlanModelCatalogPage,
  tokenPlanModelBindingFor,
  tokenPlanModelBindingForDescriptor,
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

  it("ships a provider-discovered template for Agent and Direct invocation", () => {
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
      editable_fields: [{ kind: "model-id", name: "model_id" }],
      invocation_scopes: ["agent-interactive", "direct"],
      model_catalog: {
        descriptor_source: "provider",
        max_models: 10_000,
        mode: "refreshable",
      },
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
    expect(template.profile_defaults.models).toEqual([
      expect.objectContaining({
        model_id: "token-plan-catalog-pending",
        verified: false,
      }),
    ]);
    expect(JSON.stringify(template)).not.toContain("sk-sp-");
  });

  it("maps an authenticated provider page into sorted cross-category descriptors", () => {
    const page = parseTokenPlanModelCatalogPage(new TextEncoder().encode(JSON.stringify({
      code: null,
      message: null,
      output: {
        models: [
          model("future-video", ["VG"], ["Text", "Image"], ["Video"]),
          model("future-text", ["TG"], ["Text"], ["Text"], [
            "structured-outputs",
            "web-search",
          ]),
          model("qwen3.8-max", ["VU"], ["Text", "Image", "Video"], ["Text"], [
            "structured-outputs",
            "web-search",
          ]),
          model("future-image", ["IG"], ["Text", "Image"], ["Image"]),
          model("future-asr", ["ASR"], ["Audio"], ["Text"]),
          model("future-tts", ["TTS"], ["Text"], ["Audio"]),
          model("future-vision", ["VU"], ["Text", "Image", "Video"], ["Text"]),
          model(
            "future-realtime",
            ["Realtime-Chatting"],
            ["Text", "Audio"],
            ["Text", "Audio"],
          ),
          model("unsupported-embedding", ["TR"], ["Text"], ["Text"]),
        ],
        page_no: 1,
        page_size: 100,
        total: 9,
      },
      request_id: "request-safe",
      success: true,
    })));

    expect(page.models.map(({ model_id }) => model_id)).toEqual([
      "future-asr",
      "future-image",
      "future-realtime",
      "future-text",
      "future-tts",
      "future-video",
      "future-vision",
      "qwen3.8-max",
    ]);
    expect(page.models.find(({ model_id }) => model_id === "future-text"))
      .toMatchObject({
        capabilities: ["text"],
        input_modalities: ["text"],
        managed_tools: ["web_search"],
        output_modalities: ["text", "json"],
        verified: true,
      });
    expect(page.models.find(({ model_id }) => model_id === "future-vision"))
      .toMatchObject({ capabilities: ["text", "vision"] });
    expect(page.models.find(({ model_id }) => model_id === "future-realtime"))
      .toMatchObject({ capabilities: ["realtime-speech"] });
    const discoveredManaged = page.models.find(({ model_id }) =>
      model_id === "qwen3.8-max"
    );
    expect(discoveredManaged).toMatchObject({
        managed_tools: [
          "code_interpreter",
          "image_search",
          "web_extractor",
          "web_search",
          "web_search_image",
        ],
      });
    expect(tokenPlanModelBindingForDescriptor(discoveredManaged!).protocols)
      .toContain("responses");
    expect(page.total).toBe(9);
  });

  it("infers callable capabilities when provider catalog rows omit capabilities", () => {
    const page = parseTokenPlanModelCatalogPage(new TextEncoder().encode(JSON.stringify({
      output: {
        models: [
          modelWithoutCapabilities("modality-text", ["Text"], ["Text"]),
          modelWithoutCapabilities("modality-vision", ["Text", "Image"], ["Text"]),
          modelWithoutCapabilities("modality-image", ["Text"], ["Image"]),
          modelWithoutCapabilities("modality-video", ["Text", "Image"], ["Video"]),
          modelWithoutCapabilities("modality-asr", ["Audio"], ["Text"]),
          modelWithoutCapabilities("modality-tts", ["Text"], ["Audio"]),
          modelWithoutCapabilities(
            "modality-realtime",
            ["Text", "Audio"],
            ["Text", "Audio"],
          ),
        ],
        page_no: 1,
        page_size: 100,
        total: 7,
      },
      success: true,
    })));

    expect(Object.fromEntries(page.models.map(({ capabilities, model_id }) => [
      model_id,
      capabilities,
    ]))).toEqual({
      "modality-asr": ["transcription"],
      "modality-image": ["image"],
      "modality-realtime": ["realtime-speech"],
      "modality-text": ["text"],
      "modality-tts": ["speech"],
      "modality-video": ["video"],
      "modality-vision": ["text", "vision"],
    });
  });

  it("derives generic image protocol and reference roles from discovered modalities", () => {
    const page = parseTokenPlanModelCatalogPage(new TextEncoder().encode(JSON.stringify({
      output: {
        models: [
          model("future-image-edit", ["IG"], ["Text", "Image"], ["Image"]),
          model("future-image-text", ["IG"], ["Text"], ["Image"]),
        ],
        page_no: 1,
        page_size: 100,
        total: 2,
      },
      success: true,
    })));
    const created = createProfileFromTemplate({
      alias: "Future image catalog",
      profile_id: "provider_profile_01j00000000000000000000000",
      template_id: "aliyun-token-plan-personal",
    });
    const profile = assertProfileMatchesTemplate({ ...created, models: page.models });

    expect(createTokenPlanImageBindings(profile).map(({ protocol }) => ({
      input_roles: protocol.input_roles,
      model_id: protocol.model_id,
      protocol: protocol.protocol,
    }))).toEqual([
      {
        input_roles: ["reference_image"],
        model_id: "future-image-edit",
        protocol: "token-plan-image-sync",
      },
      {
        input_roles: [],
        model_id: "future-image-text",
        protocol: "token-plan-image-sync",
      },
    ]);
  });

  it("registers a discovered video-input vision model without inventing image input", () => {
    const page = parseTokenPlanModelCatalogPage(new TextEncoder().encode(JSON.stringify({
      output: {
        models: [model(
          "future-video-vision",
          ["VU"],
          ["Text", "Video"],
          ["Text"],
        )],
        page_no: 1,
        page_size: 100,
        total: 1,
      },
      success: true,
    })));
    const created = createProfileFromTemplate({
      alias: "Future video vision catalog",
      profile_id: "provider_profile_01j00000000000000000000000",
      template_id: "aliyun-token-plan-personal",
    });
    const profile = assertProfileMatchesTemplate({ ...created, models: page.models });

    expect(createTokenPlanVisionBindings(profile).map(({ protocol }) => ({
      input_roles: protocol.input_roles,
      model_id: protocol.model_id,
    }))).toEqual([{
      input_roles: ["reference_video"],
      model_id: "future-video-vision",
    }]);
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

  it("keeps protocol metadata independent from credential formatting", () => {
    expect(tokenPlanModelBindingFor("qwen3.8-max").protocols).toEqual([
      "chat-completions",
      "responses",
    ]);
    expect(() => tokenPlanModelBindingFor("qwen3.8-max-preview"))
      .toThrowError(new TypeError("Unknown Token Plan model"));
  });
});

function model(
  id: string,
  capabilities: readonly string[],
  requestModality: readonly string[],
  responseModality: readonly string[],
  features: readonly string[] = [],
) {
  return {
    capabilities,
    features,
    inference_metadata: {
      request_modality: requestModality,
      response_modality: responseModality,
    },
    model: id,
  };
}

function modelWithoutCapabilities(
  id: string,
  requestModality: readonly string[],
  responseModality: readonly string[],
) {
  return {
    features: [],
    inference_metadata: {
      request_modality: requestModality,
      response_modality: responseModality,
    },
    model: id,
  };
}

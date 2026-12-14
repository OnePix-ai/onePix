import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  createProfileFromTemplate,
  assertProfileMatchesTemplate,
  createTokenPlanImageBindings,
  listTokenPlanModelBindings,
  listTokenPlanReviewedModelDescriptors,
  normalizeTokenPlanModelParameterSchemas,
  providerTemplateById,
  TOKEN_PLAN_ADAPTER,
  TOKEN_PLAN_CHAT_BASE_PATH,
  TOKEN_PLAN_ORIGIN,
  parseTokenPlanOpenAiModelCatalog,
  tokenPlanManualModelDescriptor,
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

const ORIGINAL_TEXT_AND_VISION_MODEL_IDS = [
  "deepseek-v4-flash-0731",
  "deepseek-v4-pro",
  "deepseek-v4-pro-0813",
  "glm-5.2",
  "qwen3.6-flash",
  "qwen3.7-max",
  "qwen3.7-plus",
  "qwen3.8-max",
] as const;
const CURRENT_VISION_MODELS = [
  ["qwen4-max", 1_000_000, true],
  ["qwen4-max-preview", 1_000_000, true],
  ["qwen3.8-flash", 1_000_000, true],
  ["deepseek-v4.1-flash", 1_000_000, false],
  ["deepseek-v4.1-flash-1017", 1_000_000, false],
  ["glm-5.4", 1_048_576, false],
  ["qwen3.6-plus", 1_000_000, true],
  ["kimi-k2.5", 262_144, true],
  ["kimi-k2.6", 262_144, true],
  ["kimi-k2.7-code", 262_144, true],
  ["kimi-k3.1-pro", 1_048_576, false],
] as const;
const MEDIA_MODEL_IDS = [
  "happywan",
  "wan3.0-video",
  "happyhorse-1.1-i2v",
  "happyhorse-1.1-r2v",
  "happyhorse-1.1-t2v",
  "qwen-audio-3.0-tts-plus",
  "qwen-audio-3.0-asr-flash",
  "qwen-image-3.0-pro",
  "wan2.7-image",
  "wan2.7-image-pro",
] as const;
describe("Token Plan Personal catalog", () => {
  it("exposes bounded Token Plan concurrency without changing timeout policies", () => {
    const template = providerTemplateById("aliyun-token-plan-personal");
    expect(template.editable_fields).toContainEqual({ kind: "integer", name: "concurrency", minimum: 1, maximum: 64 });
    expect(template.profile_defaults.limits.concurrency).toBe(2);
  });

  it("parses the supported models from the dated official evidence catalog", () => {
    expect(evidence.catalog_date).toBe("2026-08-23");
    expect(evidence.origin).toBe(TOKEN_PLAN_ORIGIN);
    expect(evidence.models).toHaveLength(16);
    expect(new Set(evidence.models.map(({ model_id }) => model_id)).size).toBe(16);
    expect(new Set(evidence.models.flatMap(({ capabilities }) => capabilities)))
      .toEqual(new Set([
        "image",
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

  it("publishes the reviewed text, vision, image, video, TTS, and ASR bindings", () => {
    const bindings = listTokenPlanModelBindings();

    expect(bindings.map(({ model_id }) => model_id)).toEqual(
      [...ORIGINAL_TEXT_AND_VISION_MODEL_IDS, ...CURRENT_VISION_MODELS.map(([id]) => id), ...MEDIA_MODEL_IDS].sort(),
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
      if (binding.model_id === "happyhorse-1.1-r2v") expect(binding.input_modalities).toEqual(["text", "image"]);
      else if (!["happywan", "wan3.0-video"].includes(binding.model_id) &&
        !CURRENT_VISION_MODELS.some(([id]) => id === binding.model_id)) expect(evidence.models).toContainEqual({
        capabilities: binding.capabilities,
        harness_tools: binding.harness_tools,
        input_modalities: binding.input_modalities,
        model_id: binding.model_id,
        output_modalities: binding.output_modalities,
        protocols: binding.protocols,
      });
    }
  });

  it.each(CURRENT_VISION_MODELS)("recognizes the exact vision inputs of %s on authenticated discovery", (id, context, videos) => {
    const listed = parseTokenPlanOpenAiModelCatalog(openAiCatalogBytes([id]));
    const model = listed.find(row => row.model_id === id);
    expect(model).toMatchObject({
      capabilities: ["text", "vision"],
      input_modalities: videos ? ["text", "image", "video"] : ["text", "image"],
      context_window_tokens: context,
      verified: true,
    });
    expect(model).toEqual(tokenPlanManualModelDescriptor(id));
    expect(listed.filter(row => row.capabilities.includes("vision")).map(row => row.model_id)).toEqual([id]);
  });

  it("keeps unreviewed lookalikes out of vision and never invents a team entitlement", () => {
    const models = parseTokenPlanOpenAiModelCatalog(openAiCatalogBytes(["qwen4-max-test", "deepseek-v4.1-flash-preview", "glm-5.3"]));
    expect(models.filter(model => model.capabilities.includes("vision"))).toEqual([]);
    expect(models.some(model => model.model_id === "kimi-k3.1-pro")).toBe(false);
  });

  it("discovers native HappyWan with full input modalities only under its Token Plan ID", () => {
    const models = parseTokenPlanOpenAiModelCatalog(openAiCatalogBytes(["qwen3.8-max", "happywan-prime", "happywan-prime-us"]));
    expect(models.filter(model => model.model_id.startsWith("happywan")).map(model => [model.model_id, model.input_modalities]))
      .toEqual([["happywan", ["text", "image", "video", "audio"]]]);
  });

  it("does not infer a runnable type from an unfamiliar catalog ID", () => {
    const template = providerTemplateById("aliyun-token-plan-personal");
    expect(template.profile_defaults.models[0]).toMatchObject({ catalog_status: "pending", verified: false });
    const discovered = parseTokenPlanOpenAiModelCatalog(openAiCatalogBytes(["future-unclassified-id"]));
    expect(discovered.find(({ model_id }) => model_id === "future-unclassified-id")).toMatchObject({ catalog_status: "pending", capabilities: [], verified: false });
  });

  it("gives a manually entered reviewed ID its documented protocol and capabilities", () => {
    const model = tokenPlanManualModelDescriptor("qwen-image-3.0-pro");

    expect(model).toMatchObject({ model_id: "qwen-image-3.0-pro", capabilities: ["image"], verified: true });
    expect(tokenPlanModelBindingForDescriptor(model).protocols).toEqual(["dashscope-multimodal-generation"]);
  });

  it("retains the text route of an explicitly configured visual chat model after refresh", () => {
    const id = "unknown-route-x";
    const previous = { ...tokenPlanManualModelDescriptor(id, "text", true),
      capabilities: ["text", "vision"] as const, input_modalities: ["text", "image"] as const, vision_override: true };
    const refreshed = parseTokenPlanOpenAiModelCatalog(openAiCatalogBytes([id]), [previous]);
    expect(refreshed.find(row => row.model_id === id)).toMatchObject({
      catalog_status: "available", verified: true, capabilities: expect.arrayContaining(["text"]),
    });
  });

  it("accepts listed Token Plan chat input modalities without promoting image generators or granting video", () => {
    const modalities = {input_modalities: ["text", "image"], output_modalities: ["text"]};
    const data = [
      {id: "aliased-chat", architecture: modalities},
      {id: "qwen4-max", input_modalities: ["text"], output_modalities: ["text"]},
      {id: "future-image", ...modalities, output_modalities: ["image"]},
    ].map(row => ({...row, object: "model"}));
    const rows = parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({object: "list", data})));
    expect(rows.find(m => m.model_id === "aliased-chat")).toMatchObject({
      capabilities: ["text", "vision"], listed_image_input: true, input_modalities: ["text", "image"],
    });
    expect(rows.find(m => m.model_id === "qwen4-max")).toMatchObject({
      capabilities: ["text"], listed_image_input: false, input_modalities: ["text"],
    });
    expect(rows.find(m => m.model_id === "future-image")?.capabilities).toEqual(["image"]);
  });

  it("leaves an unknown manual ID unclassified until that exact ID is discovered", () => {
    const pending = tokenPlanManualModelDescriptor("future-image-edit");

    expect(pending).toMatchObject({
      model_id: "future-image-edit",
      catalog_status: "pending",
      verified: false,
      capabilities: [],
      input_modalities: [],
      output_modalities: [],
    });
    expect(() => tokenPlanModelBindingForDescriptor(pending)).toThrow("Unknown Token Plan model");

    const refreshed = parseTokenPlanOpenAiModelCatalog(openAiCatalogBytes([
      "future-image-edit",
      "future-image-realtime",
    ]));
    const discovered = refreshed.find(({ model_id }) => model_id === pending.model_id)!;
    expect(discovered).toMatchObject({ capabilities: ["image"], verified: true });
    expect(discovered.catalog_status).not.toBe("pending");
    expect(tokenPlanModelBindingForDescriptor(discovered).protocols).toEqual(["dashscope-multimodal-generation"]);
    expect(refreshed.some(({ model_id }) => model_id === "future-image-realtime")).toBe(false);
  });

  it.each([
    ["text", "chat-completions"],
    ["image", "dashscope-multimodal-generation"],
    ["video", "dashscope-video-generation"],
  ] as const)("uses explicit %s only after the authenticated list returns the exact ID", (type, protocol) => {
    const id = "future-unclassified-id";
    const pending = tokenPlanManualModelDescriptor(id, type);
    expect(pending).toMatchObject({ model_id: id, catalog_status: "pending", capabilities: [type], verified: false });
    expect(() => tokenPlanModelBindingForDescriptor(pending)).toThrow("Unknown Token Plan model");
    const unlisted = parseTokenPlanOpenAiModelCatalog(openAiCatalogBytes(["future-other-id"]), [pending]);
    expect(unlisted.some(({ model_id }) => model_id === id)).toBe(false);
    const refreshed = parseTokenPlanOpenAiModelCatalog(openAiCatalogBytes([id]), [pending]);
    const available = refreshed.find(({ model_id }) => model_id === id)!;
    expect(available).toMatchObject({ model_id: id, catalog_status: "available", capabilities: [type], verified: true });
    expect(tokenPlanModelBindingForDescriptor(available)).toMatchObject({ model_id: id, protocols: [protocol] });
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
      ],
      display_name: "Alibaba Cloud Model Studio Token Plan Personal",
      editable_fields: [
        { kind: "integer", name: "concurrency", minimum: 1, maximum: 64 },
        { kind: "model-id", name: "model_id" },
        {
          kind: "integer",
          maximum: 1_800_000,
          minimum: 30_000,
          name: "first_byte_timeout_ms",
        },
        {
          kind: "integer",
          maximum: 1_800_000,
          minimum: 30_000,
          name: "idle_timeout_ms",
        },
        {
          kind: "integer",
          maximum: 1_800_000,
          minimum: 60_000,
          name: "total_timeout_ms",
        },
      ],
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
        limits: {
          first_byte_timeout_ms: 600_000,
          idle_timeout_ms: 600_000,
          total_timeout_ms: 600_000,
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

  it("merges the authenticated OpenAI model list with native-only reviewed models", () => {
    const models = parseTokenPlanOpenAiModelCatalog(openAiCatalogBytes([
      "deepseek-v4-flash-0731",
      "deepseek-v4-pro",
      "glm-5.2",
      "qwen-audio-3.0-realtime-plus",
      "qwen-audio-3.0-tts-plus",
      "qwen3.6-flash",
      "qwen3.7-max",
      "qwen3.7-plus",
      "qwen3.8-max",
      "wan2.7-image",
      "wan2.7-image-pro",
    ]));

    expect(models.map(({ model_id }) => model_id)).toEqual(
      [...ORIGINAL_TEXT_AND_VISION_MODEL_IDS, ...MEDIA_MODEL_IDS.filter(id=>id!=="wan3.0-video")].sort(),
    );
    expect(models).toHaveLength(17);
    const discoveredManaged = models.find(({ model_id }) =>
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
  });

  it("fills documented text limits without persisting a per-model reasoning declaration", () => {
    const models = parseTokenPlanOpenAiModelCatalog(openAiCatalogBytes([
      "qwen3.8-max", "qwen3.8-flash", "qwen3.7-plus", "glm-5.2", "qwen3.8-future",
    ]));
    const byId = new Map(models.map(model => [model.model_id, model]));

    for (const id of ["qwen3.8-max", "qwen3.8-flash"]) {
      expect(byId.get(id)).toHaveProperty("context_window_tokens", 1_000_000);
      expect(byId.get(id)).not.toHaveProperty("reasoning_capability");
    }
    expect(byId.get("qwen3.7-plus")).toHaveProperty("context_window_tokens", 1_000_000);
    expect(byId.get("glm-5.2")).toHaveProperty("context_window_tokens", 1_048_576);
    expect(byId.get("qwen3.8-future")).not.toHaveProperty("context_window_tokens");
    expect(byId.get("qwen3.8-future")).not.toHaveProperty("reasoning_capability");
  });

  it("does not infer JSON Object authority from the DeepSeek 1017 model name", () => {
    const models = parseTokenPlanOpenAiModelCatalog(openAiCatalogBytes([
      "auto",
      "deepseek-v4.1-flash-1017",
      "deepseek-future-text",
    ]));
    const current = models.find(({ model_id }) => model_id === "deepseek-v4.1-flash-1017")!;

    expect(current).toMatchObject({ capabilities: ["text", "vision"], output_modalities: ["text"], verified: true });
    expect(tokenPlanModelBindingForDescriptor(current)).toMatchObject({
      model_id: "deepseek-v4.1-flash-1017",
      output_modalities: ["text"],
      protocols: ["chat-completions"],
    });
    for (const modelId of ["auto", "deepseek-future-text"]) {
      expect(models.find(({ model_id }) => model_id === modelId)?.output_modalities).toEqual(["text"]);
    }
  });

  it("omits realtime and embedding families from refreshed selectable models", () => {
    const unsupported = [
      "qwen-audio-3.0-realtime-plus",
      "future-realtime",
      "realtime-future-audio",
      "qwen.audio.4.0.realtime.preview",
      "future_Realtime_audio",
      "text-embedding-v4",
      "future-embedding-vision",
    ];
    const models = parseTokenPlanOpenAiModelCatalog(openAiCatalogBytes([
      ...unsupported,
      "future-asr",
      "future-tts",
      "future-text",
    ]));

    expect(models.filter(({ model_id }) => unsupported.includes(model_id)))
      .toEqual([]);
    expect(models.filter(({ model_id }) => model_id.startsWith("future-"))
      .map(({ capabilities, model_id }) => ({ capabilities, model_id })))
      .toEqual([
        { capabilities: ["transcription"], model_id: "future-asr" },
        { capabilities: ["text"], model_id: "future-text" },
        { capabilities: ["speech"], model_id: "future-tts" },
      ]);
  });

  it("accepts refreshed profiles containing model IDs with mixed case and separators", () => {
    const profile = createProfileFromTemplate({
      alias: "Token Plan",
      profile_id: `provider_profile_${"a".repeat(26)}`,
      template_id: "aliyun-token-plan-personal",
    });
    const models = parseTokenPlanOpenAiModelCatalog(openAiCatalogBytes(["future-a", "Future-a", "future_a"]));

    expect(assertProfileMatchesTemplate({ ...profile, models }).models
      .map(({ model_id }) => model_id)
      .filter(modelId => modelId.toLowerCase().startsWith("future")))
      .toEqual(["Future-a", "future-a", "future_a"]);
  });

  it("infers callable categories for previously unseen model IDs", () => {
    const models = parseTokenPlanOpenAiModelCatalog(openAiCatalogBytes([
      "future-asr",
      "future-image",
      "future-realtime",
      "future-text",
      "future-tts",
      "future-video",
      "future-vision",
    ]));

    expect(Object.fromEntries(models
      .filter(({ model_id }) => model_id.startsWith("future-"))
      .map(({ capabilities, model_id }) => [model_id, capabilities])))
      .toEqual({
        "future-asr": ["transcription"],
        "future-image": ["image"],
        "future-text": ["text"],
        "future-tts": ["speech"],
        "future-video": ["video"],
        "future-vision": ["text", "vision"],
      });
    expect(models.find(({ model_id }) => model_id === "future-text"))
      .toMatchObject({
        input_modalities: ["text"],
        output_modalities: ["text"],
        verified: true,
      });
  });

  it("derives generic image protocol and reference roles from an unknown image ID", () => {
    const models = parseTokenPlanOpenAiModelCatalog(openAiCatalogBytes([
      "future-image-edit",
    ]));
    const created = createProfileFromTemplate({
      alias: "Future image catalog",
      profile_id: "provider_profile_01j00000000000000000000000",
      template_id: "aliyun-token-plan-personal",
    });
    const profile = assertProfileMatchesTemplate({ ...created, models });

    expect(createTokenPlanImageBindings(profile)
      .filter(({ protocol }) => protocol.model_id === "future-image-edit")
      .map(({ protocol }) => ({
      input_roles: protocol.input_roles,
      model_id: protocol.model_id,
      protocol: protocol.protocol,
    }))).toEqual([
      {
        input_roles: ["reference_image"],
        model_id: "future-image-edit",
        protocol: "token-plan-image-sync",
      },
    ]);
  });

  it("discovers each ID once and ignores provider display metadata", () => {
    const models = parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({
      object: "list", data: [
        { id: "qwen3.8-max", object: "model", owned_by: null, capabilities: ["video"] },
        { id: "qwen3.8-max", object: "model", owned_by: ["organization"] },
      ],
    })));
    expect(models).toEqual(parseTokenPlanOpenAiModelCatalog(openAiCatalogBytes(["qwen3.8-max"])));
  });

  it.each([
    ["empty data", { data: [], object: "list" }],
    ["provider error", { data: [{ id: "qwen3.8-max", object: "model" }], object: "list", error: { code: "failed" } }],
    [
      "wrong top-level object",
      { data: [{ id: "qwen3.8-max", object: "model" }], object: "collection" },
    ],
    [
      "wrong row object",
      { data: [{ id: "qwen3.8-max", object: "deployment" }], object: "list" },
    ],
    ["invalid model ID", { data: [{ id: "", object: "model" }], object: "list" }],
  ])("rejects malformed OpenAI catalog: %s", (_label, value) => {
    expect(() => parseTokenPlanOpenAiModelCatalog(
      new TextEncoder().encode(JSON.stringify(value)),
    )).toThrow();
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

function openAiCatalogBytes(modelIds: readonly string[]): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({
    data: modelIds.map((id) => ({ id, object: "model", owned_by: "system" })),
    object: "list",
  }));
}

it("refreshes the reviewed Wan3 multimodal contract only in editable current settings",()=>{
 const descriptors=listTokenPlanReviewedModelDescriptors();
 const wan=descriptors.find(model=>model.model_id==="wan3.0-video");
 expect(wan?.input_modalities).toEqual(["text","image","video","audio"]);
 const legacy={...wan!,input_modalities:["text" as const],parameter_schema:{}};
 const profile={...createProfileFromTemplate({profile_id:"provider_profile_01jv0000000000000000000000",alias:"Saved Wan3",template_id:"aliyun-token-plan-personal"}),models:[legacy]};
 const before=structuredClone(profile),updated=normalizeTokenPlanModelParameterSchemas(profile);
 expect(updated.models[0]?.input_modalities).toEqual(["text","image","video","audio"]);
 expect(updated.models[0]?.parameter_schema.properties).toHaveProperty("audio");
 expect(profile).toEqual(before);
});

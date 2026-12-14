import {
  manualProviderModelTypeSchema,
  modelDescriptorSchema,
  modelIdSchema,
  providerTemplateSchema,
  providerRequestTimeoutPolicy,
  type ManualProviderModelType,
  type ModelDescriptor,
  type ModelModality,
  type ProviderCapability,
  type ProviderTemplate,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import { z } from "zod";

import {
  tokenPlanModelBindingSchema,
  type TokenPlanHarnessTool,
  type TokenPlanModelBinding,
  type TokenPlanProtocol,
} from "./contracts.js";
import {
  tokenPlanImageParameterValidator,
  tokenPlanTtsParameterValidator,
  tokenPlanVideoParameterValidator,
} from "./media-parameters.js";
import { parseBoundedProviderJson } from "../llm/response.js";
import { catalogImageInput, catalogModalities } from "../llm/catalog-modalities.js";
import { isUnsupportedModelCatalogId } from "../catalog/unsupported-models.js";
import { directMediaModelIdSchema } from "../direct-media/contracts.js";
import { reviewedTokenPlanTextSettings, TOKEN_PLAN_PROVIDER_ID } from "./text-settings.js";

export const TOKEN_PLAN_ORIGIN =
  "https://token-plan.cn-beijing.maas.aliyuncs.com" as const;
export const TOKEN_PLAN_CHAT_BASE_PATH = "/compatible-mode/v1" as const;
export const TOKEN_PLAN_IMAGE_PATH =
  "/api/v1/services/aigc/multimodal-generation/generation" as const;
export const TOKEN_PLAN_VIDEO_PATH =
  "/api/v1/services/aigc/video-generation/video-synthesis" as const;
export const TOKEN_PLAN_TASK_PATH = "/api/v1/tasks" as const;
export const TOKEN_PLAN_TTS_PATH =
  "/api/v1/services/audio/tts/SpeechSynthesizer" as const;
export const TOKEN_PLAN_ADAPTER = Object.freeze({
  id: "aliyun-token-plan",
  version: "1.0.0",
} as const);

export const TOKEN_PLAN_CATALOG_VERSION = "2026-08-23" as const;
export const TOKEN_PLAN_PENDING_MODEL_ID = "token-plan-catalog-pending" as const;
const TOKEN_PLAN_PARAMETER_SCHEMA = Object.freeze({
  additionalProperties: false,
  properties: Object.freeze({}),
  type: "object",
} as const);
const TOKEN_PLAN_LIMITS = Object.freeze({
  concurrency: 2,
  connect_timeout_ms: 5_000,
  first_byte_timeout_ms: providerRequestTimeoutPolicy.default_ms,
  idle_timeout_ms: providerRequestTimeoutPolicy.default_ms,
  max_attempts: 3,
  retry_base_delay_ms: 250,
  retry_max_delay_ms: 5_000,
  total_timeout_ms: providerRequestTimeoutPolicy.default_ms,
} as const);

function binding(
  modelId: string,
  capabilities: TokenPlanModelBinding["capabilities"],
  inputModalities: TokenPlanModelBinding["input_modalities"],
  protocols: readonly TokenPlanProtocol[],
  harnessTools: readonly TokenPlanHarnessTool[] = [],
  outputModalities: TokenPlanModelBinding["output_modalities"] = ["text", "json"],
  jsonVisionEnableThinking?: false,
): TokenPlanModelBinding {
  const chat = protocols.includes("chat-completions");
  return tokenPlanModelBindingSchema.parse({
    base_path: chat ? TOKEN_PLAN_CHAT_BASE_PATH : "/api/v1",
    capabilities,
    chat_path: chat ? "/chat/completions" : null,
    harness_tools: harnessTools,
    input_modalities: inputModalities,
    ...(jsonVisionEnableThinking === undefined ? {} : { json_vision_enable_thinking: jsonVisionEnableThinking }),
    model_id: modelId,
    output_modalities: outputModalities,
    protocols,
  });
}

const FULL_HARNESS_TOOLS = [
  "code_interpreter",
  "image_search",
  "web_extractor",
  "web_search",
  "web_search_image",
] as const;
const TEXT_HARNESS_TOOLS = [
  "code_interpreter",
  "web_extractor",
  "web_search",
] as const;

// Model discovery returns IDs only. Use exact Personal/Team capabilities and
// keep the text JSON protocol subject to independent verification.
// https://help.aliyun.com/zh/model-studio/token-plan-team-overview
// https://help.aliyun.com/zh/model-studio/kimi-api
function visionChat(modelId: string, media: "image" | "video"): TokenPlanModelBinding {
  return binding(modelId, ["text", "vision"],
    media === "video" ? ["text", "image", "video"] : ["text", "image"],
    ["chat-completions"], [], ["text"]);
}

const tokenPlanModelBindings = Object.freeze([
  binding("deepseek-v4-flash-0731", ["text"], ["text"], ["chat-completions"]),
  binding("deepseek-v4-pro", ["text"], ["text"], ["chat-completions"]),
  binding("deepseek-v4-pro-0813", ["text"], ["text"], ["chat-completions"]),
  visionChat("deepseek-v4.1-flash", "image"),
  visionChat("deepseek-v4.1-flash-1017", "image"),
  binding("glm-5.2", ["text"], ["text"], ["chat-completions"]),
  visionChat("glm-5.4", "image"),
  binding(
    "happyhorse-1.1-i2v",
    ["video"],
    ["text", "image"],
    ["dashscope-video-generation"],
    [],
    ["video"],
  ),
  binding(
    "happyhorse-1.1-r2v",
    ["video"],
    ["text", "image"],
    ["dashscope-video-generation"],
    [],
    ["video"],
  ),
  binding(
    "happyhorse-1.1-t2v",
    ["video"],
    ["text"],
    ["dashscope-video-generation"],
    [],
    ["video"],
  ),
  binding("happywan", ["video"], ["text", "image", "video", "audio"], ["dashscope-video-generation"], [], ["video"]),
  visionChat("kimi-k2.5", "video"),
  visionChat("kimi-k2.6", "video"),
  visionChat("kimi-k2.7-code", "video"),
  visionChat("kimi-k3.1-pro", "image"),
  binding(
    "qwen-audio-3.0-asr-flash",
    ["transcription"],
    ["audio"],
    ["dashscope-multimodal-generation"],
    [],
    ["text"],
  ),
  binding(
    "qwen-audio-3.0-tts-plus",
    ["speech"],
    ["text"],
    ["dashscope-speech-synthesizer"],
    [],
    ["audio"],
  ),
  binding(
    "qwen-image-3.0-pro",
    ["image"],
    ["text", "image"],
    ["dashscope-multimodal-generation"],
    [],
    ["image"],
  ),
  binding(
    "qwen3.6-flash",
    ["text", "vision"],
    ["text", "image", "video"],
    ["chat-completions"],
    [],
    undefined,
    false,
  ),
  binding(
    "qwen3.6-plus",
    ["text", "vision"],
    ["text", "image", "video"],
    ["chat-completions"],
    [],
    ["text"],
    false,
  ),
  binding(
    "qwen3.7-max",
    ["text"],
    ["text"],
    ["chat-completions", "responses"],
    TEXT_HARNESS_TOOLS,
  ),
  binding(
    "qwen3.7-plus",
    ["text", "vision"],
    ["text", "image", "video"],
    ["chat-completions", "responses"],
    FULL_HARNESS_TOOLS,
  ),
  binding("qwen3.8-flash", ["text", "vision"], ["text", "image", "video"], ["chat-completions", "responses"], FULL_HARNESS_TOOLS),
  binding(
    "qwen3.8-max",
    ["text", "vision"],
    ["text", "image", "video"],
    ["chat-completions", "responses"],
    FULL_HARNESS_TOOLS,
  ),
  binding("qwen4-max", ["text", "vision"], ["text", "image", "video"], ["chat-completions", "responses"], FULL_HARNESS_TOOLS),
  // Saved preview IDs are routed to qwen4-max. Do not add the alias on discovery unless listed.
  binding("qwen4-max-preview", ["text", "vision"], ["text", "image", "video"], ["chat-completions", "responses"], FULL_HARNESS_TOOLS),
  binding(
    "wan2.7-image",
    ["image"],
    ["text", "image"],
    ["dashscope-multimodal-generation"],
    [],
    ["image"],
  ),
  binding(
    "wan2.7-image-pro",
    ["image"],
    ["text", "image"],
    ["dashscope-multimodal-generation"],
    [],
    ["image"],
  ),
  // Wan3 API 2026-11: independent reference media; reference audio is not exact driving.
  binding("wan3.0-video", ["video"], ["text", "image", "video", "audio"], ["dashscope-video-generation"], [], ["video"]),
]);

const bindingsByModelId = new Map(
  tokenPlanModelBindings.map((modelBinding) => [
    modelBinding.model_id,
    modelBinding,
  ]),
);

export function isReviewedTokenPlanVisionModel(modelId: string): boolean {
  return bindingsByModelId.get(modelId)?.capabilities.includes("vision") === true;
}

function descriptor(modelBinding: TokenPlanModelBinding): ModelDescriptor {
  const parameterSchema = parameterSchemaFor(modelBinding);
  return {
    adapter: TOKEN_PLAN_ADAPTER,
    capabilities: modelBinding.capabilities,
    input_modalities: modelBinding.input_modalities,
    ...(modelBinding.harness_tools.length === 0
      ? {}
      : { managed_tools: [...modelBinding.harness_tools] }),
    model_id: modelBinding.model_id,
    output_modalities: modelBinding.output_modalities,
    parameter_schema: parameterSchema,
    provider_id: TOKEN_PLAN_PROVIDER_ID,
    verified: true,
    version: TOKEN_PLAN_CATALOG_VERSION,
    ...reviewedTokenPlanTextSettings(modelBinding.model_id),
  };
}

export function listTokenPlanModelBindings(): readonly TokenPlanModelBinding[] {
  return tokenPlanModelBindings;
}

export function listTokenPlanReviewedModelDescriptors(): readonly ModelDescriptor[] {
  return Object.freeze(tokenPlanModelBindings.map(descriptor));
}

export function tokenPlanManualModelDescriptor(
  modelId: string,
  type?: ManualProviderModelType | null,
  listed = false,
): ModelDescriptor {
  const reviewed = bindingsByModelId.get(modelId);
  if (reviewed !== undefined) return descriptor(reviewed);
  return tokenPlanUnreviewedModelDescriptor(modelId, type, listed);
}

/** Also used to validate immutable snapshots from before a chat model was reviewed. */
export function tokenPlanUnreviewedModelDescriptor(
  modelId: string,
  type?: ManualProviderModelType | null,
  listed = false,
): ModelDescriptor {
  if (modelId === "happywan-prime" || modelId === "happywan-prime-us") type = null;
  if (type !== undefined && type !== null) {
    if (type !== "text") directMediaModelIdSchema.parse(modelId);
    if (modelId.trim() !== modelId || /[\p{Cc}\p{Cf}]/u.test(modelId)) throw new TypeError("Invalid Token Plan model ID");
    return modelDescriptorSchema.parse({
      ...descriptorForCapabilities(modelId, [type]),
      catalog_status: listed ? "available" : "pending",
      verified: listed,
    });
  }

  return modelDescriptorSchema.parse({
    adapter: TOKEN_PLAN_ADAPTER,
    capabilities: [],
    catalog_status: "pending",
    input_modalities: [],
    model_id: modelId,
    output_modalities: [],
    parameter_schema: TOKEN_PLAN_PARAMETER_SCHEMA,
    provider_id: TOKEN_PLAN_PROVIDER_ID,
    verified: false,
    version: TOKEN_PLAN_CATALOG_VERSION,
  });
}

/** Refresh application-owned protocol schemas when loading editable settings.
 * Retained task snapshots are immutable and must not pass through this boundary.
 */
export function normalizeTokenPlanModelParameterSchemas(
  profile: SafeProviderProfileV4,
): SafeProviderProfileV4 {
  if (profile.adapter.id !== TOKEN_PLAN_ADAPTER.id ||
    profile.adapter.version !== TOKEN_PLAN_ADAPTER.version ||
    profile.provider_id !== TOKEN_PLAN_PROVIDER_ID) return profile;
  return {
    ...profile,
    models: profile.models.map(model => model.verified &&
      model.capabilities.some(capability =>
        capability === "video" || capability === "image" || capability === "speech")
      ? (()=>{
          // This dated mapping refresh belongs only to mutable settings, never retained snapshots.
          const current=model.model_id==="wan3.0-video"?{...model,input_modalities:tokenPlanModelBindingFor("wan3.0-video").input_modalities}:model;
          return {...current,parameter_schema:parameterSchemaFor(tokenPlanModelBindingForDescriptor(current))};
        })()
      : model),
  };
}

export function tokenPlanModelBindingFor(modelId: string): TokenPlanModelBinding {
  const modelBinding = bindingsByModelId.get(modelId);
  if (modelBinding === undefined) throw new TypeError("Unknown Token Plan model");
  return modelBinding;
}

export function tokenPlanModelBindingForDescriptor(
  modelValue: ModelDescriptor,
): TokenPlanModelBinding {
  const model = modelDescriptorSchema.parse(modelValue);
  if (
    model.adapter.id !== TOKEN_PLAN_ADAPTER.id ||
    model.adapter.version !== TOKEN_PLAN_ADAPTER.version ||
    model.provider_id !== TOKEN_PLAN_PROVIDER_ID ||
    !model.verified ||
    model.catalog_status === "pending"
  ) {
    throw new TypeError("Unknown Token Plan model");
  }
  const protocols: TokenPlanProtocol[] = [];
  if (model.capabilities.some((capability) =>
    capability === "text" || capability === "vision"
  )) {
    protocols.push("chat-completions");
    if (model.managed_tools !== undefined && model.managed_tools.length > 0) {
      protocols.push("responses");
    }
  } else if (model.capabilities.includes("image") ||
    model.capabilities.includes("transcription")) {
    protocols.push("dashscope-multimodal-generation");
  } else if (model.capabilities.includes("video")) {
    protocols.push("dashscope-video-generation");
  } else if (model.capabilities.includes("speech")) {
    protocols.push("dashscope-speech-synthesizer");
  }
  if (protocols.length === 0) throw new TypeError("Unknown Token Plan model");
  const harnessTools = (model.managed_tools ?? []).flatMap((tool) =>
    tokenPlanHarnessTools.has(tool as TokenPlanHarnessTool)
      ? [tool as TokenPlanHarnessTool]
      : []
  );
  return binding(
    model.model_id,
    model.capabilities,
    model.input_modalities,
    protocols,
    harnessTools,
    model.output_modalities,
    bindingsByModelId.get(model.model_id)?.json_vision_enable_thinking,
  );
}

export function tokenPlanPersonalTemplate(): ProviderTemplate {
  return providerTemplateSchema.parse({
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
        maximum: providerRequestTimeoutPolicy.max_ms,
        minimum: 30_000,
        name: "first_byte_timeout_ms",
      },
      {
        kind: "integer",
        maximum: providerRequestTimeoutPolicy.max_ms,
        minimum: 30_000,
        name: "idle_timeout_ms",
      },
      {
        kind: "integer",
        maximum: providerRequestTimeoutPolicy.max_ms,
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
      limits: TOKEN_PLAN_LIMITS,
      models: [{
        adapter: TOKEN_PLAN_ADAPTER,
        capabilities: ["text"],
        catalog_status: "pending",
        input_modalities: ["text"],
        model_id: TOKEN_PLAN_PENDING_MODEL_ID,
        output_modalities: ["text"],
        parameter_schema: TOKEN_PLAN_PARAMETER_SCHEMA,
        provider_id: TOKEN_PLAN_PROVIDER_ID,
        verified: false,
        version: TOKEN_PLAN_CATALOG_VERSION,
      }],
      result_origins: [
        "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com",
      ],
    },
    provider_id: TOKEN_PLAN_PROVIDER_ID,
    template_id: "aliyun-token-plan-personal",
    template_version: 1,
  });
}

const tokenPlanHarnessTools = new Set<TokenPlanHarnessTool>([
  "code_interpreter",
  "image_search",
  "web_extractor",
  "web_search",
  "web_search_image",
]);

const tokenPlanOpenAiModelSchema = z.object({
  ...catalogModalities.shape,
  id: modelIdSchema,
  object: z.literal("model"),
  error: z.null().optional(),
});

const tokenPlanOpenAiCatalogSchema = z.object({
  data: z.array(tokenPlanOpenAiModelSchema).min(1).max(10_000),
  object: z.literal("list"),
  error: z.null().optional(),
});

const nativeOnlyReviewedModelIds = Object.freeze([
  "deepseek-v4-pro-0813",
  "happyhorse-1.1-i2v",
  "happyhorse-1.1-r2v",
  "happyhorse-1.1-t2v",
  "happywan",
  "qwen-audio-3.0-asr-flash",
  "qwen-image-3.0-pro",
] as const);

export function parseTokenPlanOpenAiModelCatalog(
  body: Uint8Array,
  configuredModels: readonly ModelDescriptor[] = [],
): readonly ModelDescriptor[] {
  const parsed = tokenPlanOpenAiCatalogSchema.parse(
    parseBoundedProviderJson(body),
  );
  const byId = new Map<string, ModelDescriptor>();
  const configuredById = new Map(configuredModels.map(model => [model.model_id, model]));
  for (const source of parsed.data) {
    // The provider may list model families that onePix does not integrate.
    // Omit them before generic inference can make them selectable as text.
    if (byId.has(source.id) || isUnsupportedModelCatalogId(source.id) || source.id === "happywan-prime" || source.id === "happywan-prime-us") continue;
    const imageInput = catalogImageInput(source);
    let model = descriptorForDiscoveredModel(source.id, configuredById.get(source.id));
    if (model.capabilities.length === 0 && imageInput &&
        (source.output_modalities ?? source.architecture?.output_modalities)?.includes("text")) {
      model = descriptorForCapabilities(source.id, ["text"]);
    }
    if (imageInput !== undefined && model.capabilities.includes("text")) {
      model = {
        ...model, listed_image_input: imageInput,
        capabilities: imageInput ? ["text", "vision"] : ["text"],
        input_modalities: imageInput
          ? model.input_modalities.includes("video") ? ["text", "image", "video"] : ["text", "image"]
          : ["text"],
      };
    }
    byId.set(source.id, model);
  }
  for (const modelId of nativeOnlyReviewedModelIds) {
    if (byId.has(modelId)) continue;
    const modelBinding = bindingsByModelId.get(modelId);
    if (modelBinding === undefined) throw new TypeError("Unknown Token Plan model");
    byId.set(modelId, descriptor(modelBinding));
  }
  return Object.freeze([...byId.keys()].sort().map(modelId => byId.get(modelId)!));
}

function descriptorForDiscoveredModel(modelId: string, configured?: ModelDescriptor): ModelDescriptor {
  const reviewed = bindingsByModelId.get(modelId);
  if (reviewed !== undefined) return descriptor(reviewed);
  if (configured?.catalog_status !== undefined) {
    const chat = configured.capabilities.includes("text") && configured.capabilities.includes("vision");
    const type = manualProviderModelTypeSchema.safeParse(chat ? "text"
      : configured.capabilities.length === 1 ? configured.capabilities[0] : undefined);
    if (type.success) return tokenPlanManualModelDescriptor(modelId, type.data, true);
  }
  const capabilities = inferCapabilitiesFromModelId(modelId);
  return capabilities.length === 0
    ? tokenPlanManualModelDescriptor(modelId)
    : descriptorForCapabilities(modelId, capabilities);
}

function descriptorForCapabilities(modelId: string, capabilities: readonly ProviderCapability[]): ModelDescriptor {
  const modalities = defaultModalities(capabilities);
  const preliminary = modelDescriptorSchema.parse({
    adapter: TOKEN_PLAN_ADAPTER,
    capabilities,
    input_modalities: modalities.input,
    model_id: modelId,
    output_modalities: modalities.output,
    parameter_schema: TOKEN_PLAN_PARAMETER_SCHEMA,
    provider_id: TOKEN_PLAN_PROVIDER_ID,
    verified: true,
    version: TOKEN_PLAN_CATALOG_VERSION,
    ...reviewedTokenPlanTextSettings(modelId),
  });
  return modelDescriptorSchema.parse({
    ...preliminary,
    parameter_schema: parameterSchemaFor(
      tokenPlanModelBindingForDescriptor(preliminary),
    ),
  });
}

function inferCapabilitiesFromModelId(
  modelId: string,
): readonly ProviderCapability[] {
  const category = (value: string): boolean =>
    new RegExp(`(?:^|[-_.])${value}(?:$|[-_.])`, "u").test(modelId);
  if (category("asr") || category("transcription")) return ["transcription"];
  if (category("tts") || category("speech")) return ["speech"];
  if (category("image")) return ["image"];
  if (category("video") || category("[irt]2v")) return ["video"];
  if (category("vision") || category("vl") || category("omni")) {
    return ["text", "vision"];
  }
  const textFamily = /^(?:qwen(?:\d|[-_.](?:max|plus|turbo|coder|long|flash))|(?:deepseek|glm|kimi|minimax|mimo)[-_.]|kimi\/kimi[-_.]|zhipu\/glm[-_.])/iu;
  return modelId === "auto" || category("text") || textFamily.test(modelId) ? ["text"] : [];
}

function defaultModalities(capabilities: readonly ProviderCapability[]): {
  readonly input: readonly ModelModality[];
  readonly output: readonly ModelModality[];
} {
  if (capabilities.includes("speech")) return { input: ["text"], output: ["audio"] };
  if (capabilities.includes("transcription")) {
    return { input: ["audio"], output: ["text"] };
  }
  if (capabilities.includes("video")) return { input: ["text"], output: ["video"] };
  if (capabilities.includes("image")) {
    return { input: ["text", "image"], output: ["image"] };
  }
  if (capabilities.includes("vision")) {
    return { input: ["text", "image", "video"], output: ["text"] };
  }
  return { input: ["text"], output: ["text"] };
}

function parameterSchemaFor(
  modelBinding: TokenPlanModelBinding,
): ModelDescriptor["parameter_schema"] {
  if (modelBinding.capabilities.includes("image")) {
    return tokenPlanImageParameterValidator(modelBinding).parameter_schema;
  }
  if (modelBinding.capabilities.includes("video")) {
    return tokenPlanVideoParameterValidator(modelBinding)
      .parameters.parameter_schema;
  }
  if (modelBinding.capabilities.includes("speech")) {
    return tokenPlanTtsParameterValidator(modelBinding).parameter_schema;
  }
  return TOKEN_PLAN_PARAMETER_SCHEMA;
}

import {
  providerTemplateSchema,
  type ModelDescriptor,
  type ProviderTemplate,
} from "@onepix/model-ports";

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

export const TOKEN_PLAN_ORIGIN =
  "https://token-plan.cn-beijing.maas.aliyuncs.com" as const;
export const TOKEN_PLAN_CHAT_BASE_PATH = "/compatible-mode/v1" as const;
export const TOKEN_PLAN_CREDENTIAL_PREFIX = "sk-sp-" as const;
export const TOKEN_PLAN_IMAGE_PATH =
  "/api/v1/services/aigc/multimodal-generation/generation" as const;
export const TOKEN_PLAN_VIDEO_PATH =
  "/api/v1/services/aigc/video-generation/video-synthesis" as const;
export const TOKEN_PLAN_TASK_PATH = "/api/v1/tasks" as const;
export const TOKEN_PLAN_TTS_PATH =
  "/api/v1/services/audio/tts/SpeechSynthesizer" as const;
export const TOKEN_PLAN_REALTIME_PROTOCOL_STATUS =
  "protocol-verification-required" as const;
export const TOKEN_PLAN_ADAPTER = Object.freeze({
  id: "aliyun-token-plan",
  version: "1.0.0",
} as const);

const TOKEN_PLAN_PROVIDER_ID = "aliyun-token-plan";
const TOKEN_PLAN_CATALOG_VERSION = "2026-08-23";
const TOKEN_PLAN_PARAMETER_SCHEMA = Object.freeze({
  additionalProperties: false,
  properties: Object.freeze({}),
  type: "object",
} as const);
const TOKEN_PLAN_LIMITS = Object.freeze({
  concurrency: 2,
  connect_timeout_ms: 5_000,
  first_byte_timeout_ms: 30_000,
  idle_timeout_ms: 30_000,
  max_attempts: 3,
  retry_base_delay_ms: 250,
  retry_max_delay_ms: 5_000,
  total_timeout_ms: 60_000,
} as const);

function binding(
  modelId: string,
  capabilities: TokenPlanModelBinding["capabilities"],
  inputModalities: TokenPlanModelBinding["input_modalities"],
  protocols: readonly TokenPlanProtocol[],
  harnessTools: readonly TokenPlanHarnessTool[] = [],
  outputModalities: TokenPlanModelBinding["output_modalities"] = ["text", "json"],
): TokenPlanModelBinding {
  const chat = protocols.includes("chat-completions");
  return tokenPlanModelBindingSchema.parse({
    base_path: chat ? TOKEN_PLAN_CHAT_BASE_PATH : "/api/v1",
    capabilities,
    chat_path: chat ? "/chat/completions" : null,
    harness_tools: harnessTools,
    input_modalities: inputModalities,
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

const tokenPlanModelBindings = Object.freeze([
  binding("deepseek-v4-flash-0731", ["text"], ["text"], ["chat-completions"]),
  binding("deepseek-v4-pro", ["text"], ["text"], ["chat-completions"]),
  binding("deepseek-v4-pro-0813", ["text"], ["text"], ["chat-completions"]),
  binding("glm-5.2", ["text"], ["text"], ["chat-completions"]),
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
    ["text", "image", "video"],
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
  binding(
    "qwen-audio-3.0-asr-flash",
    ["transcription"],
    ["audio"],
    ["dashscope-multimodal-generation"],
    [],
    ["text"],
  ),
  binding(
    "qwen-audio-3.0-realtime-plus",
    ["realtime-speech"],
    ["text", "audio"],
    ["dashscope-realtime"],
    [],
    ["text", "audio"],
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
  binding(
    "qwen3.8-max",
    ["text", "vision"],
    ["text", "image", "video"],
    ["chat-completions", "responses"],
    FULL_HARNESS_TOOLS,
  ),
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
]);

const bindingsByModelId = new Map(
  tokenPlanModelBindings.map((modelBinding) => [
    modelBinding.model_id,
    modelBinding,
  ]),
);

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
    verified: !modelBinding.capabilities.includes("realtime-speech"),
    version: TOKEN_PLAN_CATALOG_VERSION,
  };
}

export function listTokenPlanModelBindings(): readonly TokenPlanModelBinding[] {
  return tokenPlanModelBindings;
}

export function tokenPlanModelBindingFor(modelId: string): TokenPlanModelBinding {
  const modelBinding = bindingsByModelId.get(modelId);
  if (modelBinding === undefined) throw new TypeError("Unknown Token Plan model");
  return modelBinding;
}

export function tokenPlanPersonalTemplate(): ProviderTemplate {
  const implemented = new Set([
    "deepseek-v4-flash-0731",
    "deepseek-v4-pro",
    "deepseek-v4-pro-0813",
    "glm-5.2",
    "happyhorse-1.1-i2v",
    "happyhorse-1.1-r2v",
    "happyhorse-1.1-t2v",
    "qwen-audio-3.0-asr-flash",
    "qwen-audio-3.0-realtime-plus",
    "qwen-audio-3.0-tts-plus",
    "qwen-image-3.0-pro",
    "qwen3.6-flash",
    "qwen3.7-max",
    "qwen3.7-plus",
    "qwen3.8-max",
    "wan2.7-image",
    "wan2.7-image-pro",
  ]);
  return providerTemplateSchema.parse({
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
      limits: TOKEN_PLAN_LIMITS,
      models: tokenPlanModelBindings.filter(({ model_id }) =>
        implemented.has(model_id)
      ).map(descriptor),
      result_origins: [
        "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com",
      ],
    },
    provider_id: TOKEN_PLAN_PROVIDER_ID,
    template_id: "aliyun-token-plan-personal",
    template_version: 1,
  });
}

function parameterSchemaFor(
  modelBinding: TokenPlanModelBinding,
): ModelDescriptor["parameter_schema"] {
  if (modelBinding.capabilities.includes("image")) {
    return tokenPlanImageParameterValidator(modelBinding.model_id).parameter_schema;
  }
  if (modelBinding.capabilities.includes("video")) {
    return tokenPlanVideoParameterValidator(modelBinding.model_id)
      .parameters.parameter_schema;
  }
  if (modelBinding.capabilities.includes("speech")) {
    return tokenPlanTtsParameterValidator(modelBinding.model_id).parameter_schema;
  }
  return TOKEN_PLAN_PARAMETER_SCHEMA;
}

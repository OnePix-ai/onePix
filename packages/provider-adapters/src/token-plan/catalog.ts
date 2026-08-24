import {
  modelDescriptorSchema,
  modelIdSchema,
  providerTemplateSchema,
  type ModelDescriptor,
  type ModelModality,
  type ProviderCapability,
  type ProviderTemplate,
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

const TOKEN_PLAN_PROVIDER_ID = "aliyun-token-plan";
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
    verified: true,
    version: TOKEN_PLAN_CATALOG_VERSION,
  };
}

export function listTokenPlanModelBindings(): readonly TokenPlanModelBinding[] {
  return tokenPlanModelBindings;
}

export function listTokenPlanReviewedModelDescriptors(): readonly ModelDescriptor[] {
  return Object.freeze(tokenPlanModelBindings.map(descriptor));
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
    !model.verified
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
  } else if (model.capabilities.includes("realtime-speech")) {
    protocols.push("dashscope-realtime");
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
      limits: TOKEN_PLAN_LIMITS,
      models: [{
        adapter: TOKEN_PLAN_ADAPTER,
        capabilities: ["text"],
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

const providerCatalogModelSchema = z.object({
  capabilities: z.array(z.string().min(1).max(64)).max(32).optional(),
  features: z.array(z.string().min(1).max(64)).max(32).optional(),
  inference_metadata: z.object({
    request_modality: z.array(z.string().min(1).max(32)).max(8),
    response_modality: z.array(z.string().min(1).max(32)).max(8),
  }).passthrough().optional(),
  model: modelIdSchema,
}).passthrough();

const providerCatalogPageSchema = z.object({
  output: z.object({
    models: z.array(providerCatalogModelSchema).max(10_000),
    page_no: z.number().int().positive(),
    page_size: z.number().int().positive().max(10_000),
    total: z.number().int().nonnegative().max(10_000),
  }).passthrough(),
  success: z.literal(true),
}).passthrough();

export interface TokenPlanModelCatalogPage {
  readonly model_ids: readonly string[];
  readonly models: readonly ModelDescriptor[];
  readonly page_no: number;
  readonly page_size: number;
  readonly received: number;
  readonly total: number;
}

export function parseTokenPlanModelCatalogPage(
  body: Uint8Array,
): TokenPlanModelCatalogPage {
  const parsed = providerCatalogPageSchema.parse(parseBoundedProviderJson(body));
  const seenIds = new Set<string>();
  const byId = new Map<string, ModelDescriptor>();
  for (const source of parsed.output.models) {
    if (seenIds.has(source.model)) throw new TypeError("Duplicate Token Plan model");
    seenIds.add(source.model);
    const model = descriptorFromProviderModel(source);
    if (model !== undefined) byId.set(model.model_id, model);
  }
  return Object.freeze({
    model_ids: Object.freeze(parsed.output.models.map(({ model }) => model)),
    models: Object.freeze([...byId.values()].sort((left, right) =>
      left.model_id.localeCompare(right.model_id, "en")
    )),
    page_no: parsed.output.page_no,
    page_size: parsed.output.page_size,
    received: parsed.output.models.length,
    total: parsed.output.total,
  });
}

function descriptorFromProviderModel(
  source: z.infer<typeof providerCatalogModelSchema>,
): ModelDescriptor | undefined {
  const capabilities = providerCapabilities(
    source.capabilities ?? [],
    source.inference_metadata?.request_modality ?? [],
    source.inference_metadata?.response_modality ?? [],
  );
  if (capabilities.length === 0) return undefined;
  const inputModalities = providerModalities(
    source.inference_metadata?.request_modality ?? [],
  );
  const outputModalities = providerModalities(
    source.inference_metadata?.response_modality ?? [],
  );
  const defaults = defaultModalities(capabilities);
  const managedTools = capabilities.includes("text")
    ? providerManagedTools(source.model, source.features ?? [])
    : [];
  const preliminary = modelDescriptorSchema.parse({
    adapter: TOKEN_PLAN_ADAPTER,
    capabilities,
    input_modalities: inputModalities.length === 0
      ? defaults.input
      : inputModalities,
    ...(managedTools.length === 0 ? {} : { managed_tools: managedTools }),
    model_id: source.model,
    output_modalities: outputModalities.length === 0
      ? defaults.output
      : outputModalities,
    parameter_schema: TOKEN_PLAN_PARAMETER_SCHEMA,
    provider_id: TOKEN_PLAN_PROVIDER_ID,
    verified: true,
    version: TOKEN_PLAN_CATALOG_VERSION,
  });
  const output = preliminary.capabilities.includes("text") &&
      (source.features ?? []).includes("structured-outputs") &&
      !preliminary.output_modalities.includes("json")
    ? modelDescriptorSchema.parse({
        ...preliminary,
        output_modalities: [...preliminary.output_modalities, "json"],
      })
    : preliminary;
  const modelBinding = tokenPlanModelBindingForDescriptor(output);
  return modelDescriptorSchema.parse({
    ...output,
    parameter_schema: parameterSchemaFor(modelBinding),
  });
}

function providerManagedTools(
  modelId: string,
  features: readonly string[],
): readonly TokenPlanHarnessTool[] {
  const reviewed = bindingsByModelId.get(modelId);
  const tools = new Set<TokenPlanHarnessTool>(reviewed?.harness_tools ?? []);
  const featureTools: Readonly<Record<string, TokenPlanHarnessTool>> = {
    "code-interpreter": "code_interpreter",
    code_interpreter: "code_interpreter",
    "image-search": "image_search",
    image_search: "image_search",
    "web-extractor": "web_extractor",
    web_extractor: "web_extractor",
    "web-search": "web_search",
    web_search: "web_search",
    "web-search-image": "web_search_image",
    web_search_image: "web_search_image",
  };
  for (const feature of features) {
    const tool = featureTools[feature];
    if (tool !== undefined) tools.add(tool);
  }
  return [...tools].sort((left, right) => left.localeCompare(right, "en"));
}

function providerCapabilities(
  raw: readonly string[],
  request: readonly string[],
  response: readonly string[],
): ProviderCapability[] {
  const values = new Set(raw);
  const input = new Set(request.map((value) => value.toLowerCase()));
  const output = new Set(response.map((value) => value.toLowerCase()));
  const capabilities = new Set<ProviderCapability>();
  if (values.has("TG") || values.has("Reasoning")) capabilities.add("text");
  if (values.has("VU")) {
    capabilities.add("text");
    capabilities.add("vision");
  }
  if (values.has("IG")) capabilities.add("image");
  if (values.has("VG")) capabilities.add("video");
  if (values.has("ASR") || values.has("Realtime-ASR")) {
    capabilities.add("transcription");
  }
  if (values.has("TTS") || values.has("Realtime-Text-to-Speech")) {
    capabilities.add("speech");
  }
  if (
    [...values].some((value) => value.startsWith("Realtime-")) &&
    input.has("audio") &&
    output.has("audio")
  ) {
    capabilities.delete("speech");
    capabilities.delete("transcription");
    capabilities.add("realtime-speech");
  }
  if (
    values.has("Multimodal-Omni") &&
    output.has("text")
  ) {
    capabilities.add("text");
    if (input.has("image") || input.has("video")) capabilities.add("vision");
  }
  if (values.size === 0) {
    for (const capability of capabilitiesFromModalities(input, output)) {
      capabilities.add(capability);
    }
  }
  const order: readonly ProviderCapability[] = [
    "text",
    "vision",
    "image",
    "video",
    "speech",
    "transcription",
    "realtime-speech",
  ];
  return order.filter((capability) => capabilities.has(capability));
}

function capabilitiesFromModalities(
  input: ReadonlySet<string>,
  output: ReadonlySet<string>,
): readonly ProviderCapability[] {
  if (input.has("audio") && output.has("audio")) return ["realtime-speech"];
  if (output.has("video")) return ["video"];
  if (output.has("image")) return ["image"];
  if (output.has("audio")) return ["speech"];
  if (input.has("audio") && output.has("text")) return ["transcription"];
  if (output.has("text")) {
    return input.has("image") || input.has("video")
      ? ["text", "vision"]
      : ["text"];
  }
  return [];
}

function providerModalities(raw: readonly string[]): ModelModality[] {
  const values = new Set(raw.map((value) => value.toLowerCase()));
  return (["text", "image", "video", "audio"] as const).filter((value) =>
    values.has(value)
  );
}

function defaultModalities(capabilities: readonly ProviderCapability[]): {
  readonly input: readonly ModelModality[];
  readonly output: readonly ModelModality[];
} {
  if (capabilities.includes("realtime-speech")) {
    return { input: ["text", "audio"], output: ["text", "audio"] };
  }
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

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

export const TOKEN_PLAN_ORIGIN =
  "https://token-plan.cn-beijing.maas.aliyuncs.com" as const;
export const TOKEN_PLAN_CHAT_BASE_PATH = "/compatible-mode/v1" as const;
export const TOKEN_PLAN_CREDENTIAL_PREFIX = "sk-sp-" as const;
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
): TokenPlanModelBinding {
  return tokenPlanModelBindingSchema.parse({
    base_path: TOKEN_PLAN_CHAT_BASE_PATH,
    capabilities,
    chat_path: "/chat/completions",
    harness_tools: harnessTools,
    input_modalities: inputModalities,
    model_id: modelId,
    output_modalities: ["text", "json"],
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
]);

const bindingsByModelId = new Map(
  tokenPlanModelBindings.map((modelBinding) => [
    modelBinding.model_id,
    modelBinding,
  ]),
);

function descriptor(modelBinding: TokenPlanModelBinding): ModelDescriptor {
  return {
    adapter: TOKEN_PLAN_ADAPTER,
    capabilities: modelBinding.capabilities,
    input_modalities: modelBinding.input_modalities,
    model_id: modelBinding.model_id,
    output_modalities: modelBinding.output_modalities,
    parameter_schema: TOKEN_PLAN_PARAMETER_SCHEMA,
    provider_id: TOKEN_PLAN_PROVIDER_ID,
    verified: true,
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
  return providerTemplateSchema.parse({
    capabilities: ["text", "vision"],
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
      models: tokenPlanModelBindings.map(descriptor),
      result_origins: [],
    },
    provider_id: TOKEN_PLAN_PROVIDER_ID,
    template_id: "aliyun-token-plan-personal",
    template_version: 1,
  });
}

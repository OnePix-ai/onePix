import { modelDescriptorSchema, modelIdSchema, providerTemplateSchema, providerRequestTimeoutPolicy, type ModelDescriptor, type ProviderTemplate } from "@onepix/model-ports";
import { directMediaProtocolBindingBodySchema } from "../direct-media/contracts.js";
import { agentPlanImageModelIds, agentPlanImageParameterValidator } from "./image-contracts.js";
import { agentPlanVideoModelIds, agentPlanVideoParameterValidator } from "./video-contracts.js";

export const ARK_AGENT_PLAN_ID = "volcengine-agent-plan";
export const ARK_AGENT_PLAN_ADAPTER = Object.freeze({ id: ARK_AGENT_PLAN_ID, version: "1.0.0" } as const);
export const ARK_AGENT_PLAN_CATALOG_VERSION = "2026-11-05";
export const ARK_AGENT_PLAN_ORIGIN = "https://ark.cn-beijing.volces.com";
export const ARK_AGENT_PLAN_BASE_PATH = "/api/plan/v3";
const nativeModel = { adapter: ARK_AGENT_PLAN_ADAPTER, provider_id: ARK_AGENT_PLAN_ID, version: "2026-10-27", verified: true } as const;
const emptyParameterSchema = { type: "object", properties: {}, additionalProperties: false } as const;

export type ArkAgentPlanManualModelType = "text" | "image" | "video";

export function arkAgentPlanManualModelDescriptor(modelId: string, type: ArkAgentPlanManualModelType): ModelDescriptor {
  const model_id = (type === "text" ? modelIdSchema : directMediaProtocolBindingBodySchema.shape.model_id).parse(modelId);
  if (model_id.trim() !== model_id || /[\p{Cc}\p{Cf}]/u.test(model_id)) throw new TypeError("Invalid Agent Plan model ID");
  const protocol = {
    text: { input_modalities: ["text"], output_modalities: ["text", "json"], parameter_schema: emptyParameterSchema },
    image: { input_modalities: ["text", "image"], output_modalities: ["image"], parameter_schema: agentPlanImageParameterValidator.parameter_schema },
    video: { input_modalities: ["text", "image"], output_modalities: ["video"], parameter_schema: agentPlanVideoParameterValidator(model_id, true).parameter_schema },
  }[type];
  return modelDescriptorSchema.parse({ ...nativeModel, ...protocol, model_id, capabilities: [type], catalog_status: "available" });
}

export function arkAgentPlanPendingModelDescriptor(modelId: string): ModelDescriptor {
  return modelDescriptorSchema.parse({
    adapter: ARK_AGENT_PLAN_ADAPTER,
    provider_id: ARK_AGENT_PLAN_ID,
    version: ARK_AGENT_PLAN_CATALOG_VERSION,
    model_id: modelId,
    catalog_status: "pending",
    capabilities: [],
    input_modalities: [],
    output_modalities: [],
    parameter_schema: { type: "object", properties: {}, additionalProperties: false },
    verified: false,
  });
}

// Official Agent Plan supported models and routing aliases:
// https://ark.volcengine.com/region:cn-beijing/docs/agent-plan-personal-plan-overview
const textModels = [
  ["doubao-seed-2.1-pro", 1_048_576], ["doubao-seed-2.0-mini", 262_144],
  ["doubao-seed-2.1-lite", 1_048_576], ["doubao-seed-evolving", 1_048_576],
  ["deepseek-v4-flash", 1_048_576], ["deepseek-v4-pro", 1_048_576],
  ["deepseek-v4.1-flash", 1_048_576], ["deepseek-v4.1-flash-economy", 1_048_576],
  ["glm-5.3-flash", 1_048_576], ["glm-5.3", 1_048_576],
  ["kimi-k2.8-preview", 1_048_576], ["kimi-k3", 1_048_576], ["kimi-k3.1-pro", 1_048_576],
  ["ark-code-latest", 262_144], ["glm-latest", 262_144], ["kimi-latest", 262_144],
] as const;

// The Agent Plan Pi configuration specifies decimal context windows and text/image inputs.
// https://console.volcengine.com/ark/region%3Acn-beijing/docs/agent-plan-personal-pi
const visionChatModels = [
  ["glm-5.4", 1_024_000], ["minimax-m4", 1_049_000],
] as const;

export function isArkAgentPlanVisionModel(modelId: string): boolean {
  return visionChatModels.some(([id]) => id === modelId);
}

/** The old manual text route had no default window or reasoning declaration. Keep its saved overrides only. */
export function promoteArkAgentPlanModel(previous: ModelDescriptor, preset: ModelDescriptor): ModelDescriptor {
  if (previous.catalog_status !== "available" || !previous.capabilities.includes("text") ||
      !isArkAgentPlanVisionModel(preset.model_id)) return preset;
  return {
    ...preset,
    ...(previous.context_window_tokens === undefined ? {} : { context_window_tokens: previous.context_window_tokens }),
    ...(previous.reasoning_capability === undefined ? {} : { reasoning_capability: previous.reasoning_capability }),
  };
}

export function arkAgentPlanModels(): readonly ModelDescriptor[] {
  // Existing text/image/video contract identities stay stable; these protocols
  // have not changed when adding independently versioned speech models.
  return [
    ...textModels.map(([model_id, context_window_tokens]) => modelDescriptorSchema.parse({
      ...nativeModel, model_id, context_window_tokens, capabilities: ["text"], input_modalities: ["text"], output_modalities: ["text", "json"],
      parameter_schema: { type: "object", properties: {}, additionalProperties: false },
    })),
    ...visionChatModels.map(([model_id, context_window_tokens]) => modelDescriptorSchema.parse({
      ...nativeModel, model_id, version: "2026-12-08", context_window_tokens,
      capabilities: ["text", "vision"], input_modalities: ["text", "image"], output_modalities: ["text", "json"],
      parameter_schema: emptyParameterSchema,
    })),
    ...agentPlanImageModelIds.map(model_id => modelDescriptorSchema.parse({
      ...nativeModel, model_id, capabilities: ["image"], input_modalities: ["text", "image"], output_modalities: ["image"], parameter_schema: agentPlanImageParameterValidator.parameter_schema,
    })),
    ...agentPlanVideoModelIds.map(model_id => modelDescriptorSchema.parse({
      ...nativeModel, model_id, capabilities: ["video"], input_modalities: ["text", "image", "video", "audio"], output_modalities: ["video"], parameter_schema: agentPlanVideoParameterValidator(model_id).parameter_schema,
    })),
    ...([
      { model_id: "doubao-seed-tts-2.0", capabilities: ["speech"], input_modalities: ["text"], output_modalities: ["audio"] },
      { model_id: "doubao-seed-asr-2.0", capabilities: ["transcription"], input_modalities: ["audio"], output_modalities: ["text"] },
    ] as const).map(model => modelDescriptorSchema.parse({
      ...nativeModel,
      ...model,
      version: ARK_AGENT_PLAN_CATALOG_VERSION,
      parameter_schema: { type: "object", properties: {}, additionalProperties: false },
    })),
  ];
}

export function arkAgentPlanTemplate(): ProviderTemplate {
  return providerTemplateSchema.parse({
    template_id: ARK_AGENT_PLAN_ID, template_version: 1, provider_id: ARK_AGENT_PLAN_ID,
    display_name: "火山方舟 Agent Plan", capabilities: ["text", "vision", "image", "video", "speech", "transcription"], invocation_scopes: ["agent-interactive", "direct"],
    model_catalog: { mode: "refreshable", max_models: 10000, descriptor_source: "pinned" },
    editable_fields: [
      { kind: "enum", name: "base_path", default: ARK_AGENT_PLAN_BASE_PATH, options: [ARK_AGENT_PLAN_BASE_PATH] },
      { kind: "enum", name: "model_catalog_edition", default: "personal", options: ["personal", "enterprise"] },
      { kind: "integer", name: "concurrency", minimum: 1, maximum: 64 },
      { kind: "integer", name: "total_timeout_ms", minimum: 30_000, maximum: providerRequestTimeoutPolicy.max_ms },
    ],
    profile_defaults: {
      adapter: ARK_AGENT_PLAN_ADAPTER, credential_kind: "bearer", enabled: false,
      endpoint: { kind: "https", origin: ARK_AGENT_PLAN_ORIGIN, proxy: null },
      limits: { concurrency: 2, connect_timeout_ms: 5_000, first_byte_timeout_ms: providerRequestTimeoutPolicy.default_ms, idle_timeout_ms: providerRequestTimeoutPolicy.default_ms, max_attempts: 3, retry_base_delay_ms: 250, retry_max_delay_ms: 5_000, total_timeout_ms: providerRequestTimeoutPolicy.default_ms },
      models: arkAgentPlanModels(), result_origins: [],
    },
  });
}

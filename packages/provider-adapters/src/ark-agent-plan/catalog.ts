import { modelDescriptorSchema, modelIdSchema, providerTemplateSchema, providerRequestTimeoutPolicy, type ModelDescriptor, type ProviderTemplate } from "@onepix/model-ports";
import { directMediaModelIdSchema } from "../direct-media/contracts.js";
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
  const model_id = (type === "text" ? modelIdSchema : directMediaModelIdSchema).parse(modelId);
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

// Only the entries explicitly marked ["text", "image"] in the official Pi configuration support image chat.
// https://docs.volcengine.com/docs/ark/agent-plan-personal-pi?lang=zh
const textModels = [
  ["doubao-seed-2.1-pro", 1_048_576, "image"], ["doubao-seed-2.0-mini", 262_144, "image"],
  ["doubao-seed-2.1-lite", 1_048_576, "image"], ["doubao-seed-evolving", 1_048_576, "image"],
  ["deepseek-v4-flash", 1_048_576], ["deepseek-v4-pro", 1_048_576],
  ["deepseek-v4.1-flash", 1_048_576, "image"], ["deepseek-v4.1-flash-1214", 1_024_000, "image", "2026-12-15"],
  ["deepseek-v4.1-flash-economy", 1_048_576, "image"],
  ["glm-5.3-flash", 1_048_576, "image"], ["glm-5.3", 1_048_576],
  ["kimi-k2.8-preview", 1_048_576, "image"], ["kimi-k3", 1_048_576], ["kimi-k3.1-pro", 1_048_576, "image"],
  ["ark-code-latest", 262_144], ["glm-latest", 262_144], ["kimi-latest", 262_144],
  ["glm-5.4", 1_024_000, "image", "2026-12-08"], ["minimax-m4", 1_049_000, "image", "2026-12-08"],
] as const;

// ListArkAgentPlanModel may return dated Ark IDs instead of the Plan aliases.
// Only accept known multimodal snapshots. The 251128 character model is text-only.
// https://docs.volcengine.com/docs/ark/model-list?lang=zh
const arkVisionSnapshots = new Set([
  "doubao-seed-2-1-pro-260915", "doubao-seed-2-1-lite-260915", "doubao-seed-2-1-turbo-260628",
  "doubao-seed-2-1-pro-260628", "doubao-seed-2-0-lite-260428", "doubao-seed-2-0-mini-260428",
  "doubao-seed-2-0-pro-260215", "doubao-seed-character-260628",
  "deepseek-v4-1-flash-261017", "deepseek-v4-1-flash-260910", "deepseek-v4-1-flash-economy-261017",
  "deepseek-v4-1-flash-261214", "deepseek-v4-1-flash-economy-261214",
  "glm-5-4-261123", "glm-5-3-flash-260828", "kimi-k3-1-pro-261024",
]);

export function isArkAgentPlanVisionModel(modelId: string): boolean {
  return arkVisionSnapshots.has(modelId) || textModels.some(([id, , input]) => id === modelId && input === "image");
}

export function resolveArkVisionSnapshot(model: ModelDescriptor): ModelDescriptor {
  if (model.catalog_status !== "pending" || !arkVisionSnapshots.has(model.model_id)) return model;
  return {
    ...arkAgentPlanManualModelDescriptor(model.model_id, "text"),
    capabilities: ["text", "vision"], input_modalities: ["text", "image"],
  };
}

/** Restore the reviewed contract without erasing text settings or execution evidence on refresh. */
export function promoteArkAgentPlanModel(previous: ModelDescriptor, preset: ModelDescriptor): ModelDescriptor {
  if (previous.catalog_status === "pending" || !previous.capabilities.includes("text") ||
      !isArkAgentPlanVisionModel(preset.model_id)) return preset;
  return {
    ...preset,
    ...(previous.context_window_tokens === undefined ? {} : { context_window_tokens: previous.context_window_tokens }),
    ...(previous.reasoning_capability === undefined ? {} : { reasoning_capability: previous.reasoning_capability }),
    ...(previous.version !== preset.version || previous.capability_observations === undefined
      ? {} : { capability_observations: previous.capability_observations }),
    ...(previous.vision_override === undefined ? {} : { vision_override: previous.vision_override }),
  };
}

export function arkAgentPlanModels(): readonly ModelDescriptor[] {
  // Existing text/image/video contract identities stay stable; these protocols
  // have not changed when adding independently versioned speech models.
  return [
    ...textModels.map(([model_id, context_window_tokens, input, version = nativeModel.version]) => modelDescriptorSchema.parse({
      ...nativeModel, model_id, version, context_window_tokens,
      capabilities: input === "image" ? ["text", "vision"] : ["text"],
      input_modalities: input === "image" ? ["text", "image"] : ["text"], output_modalities: ["text", "json"],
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

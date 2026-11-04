import { modelDescriptorSchema, providerTemplateSchema, type ModelDescriptor, type ProviderTemplate } from "@onepix/model-ports";
import { agentPlanImageParameterValidator } from "./image-contracts.js";
import { agentPlanVideoParameterValidator } from "./video-contracts.js";

export const ARK_AGENT_PLAN_ID = "volcengine-agent-plan";
export const ARK_AGENT_PLAN_ADAPTER = Object.freeze({ id: ARK_AGENT_PLAN_ID, version: "1.0.0" } as const);
export const ARK_AGENT_PLAN_CATALOG_VERSION = "2026-11-05";
export const ARK_AGENT_PLAN_ORIGIN = "https://ark.cn-beijing.volces.com";
export const ARK_AGENT_PLAN_BASE_PATH = "/api/plan/v3";

// Official Agent Plan supported models, checked 2026-11-05:
// https://ark.volcengine.com/region:cn-beijing/docs/agent-plan-personal-plan-overview
const textModels = [
  ["doubao-seed-2.1-pro", 1_048_576], ["doubao-seed-2.0-mini", 262_144],
  ["doubao-seed-2.1-lite", 1_048_576], ["doubao-seed-evolving", 1_048_576],
  ["deepseek-v4-flash", 1_048_576], ["deepseek-v4-pro", 1_048_576],
  ["deepseek-v4.1-flash", 1_048_576], ["deepseek-v4.1-flash-economy", 1_048_576],
  ["glm-5.3-flash", 1_048_576], ["glm-5.3", 1_048_576],
  ["kimi-k2.8-preview", 1_048_576], ["kimi-k3", 1_048_576], ["kimi-k3.1-pro", 1_048_576],
  ["ark-code-latest", 262_144],
] as const;
const imageModels = ["doubao-seedream-5-0-pro", "doubao-seedream-5.0-flash"] as const;
const videoModels = ["doubao-seedance-2.5", "doubao-seedance-2.0", "doubao-seedance-2.0-fast", "doubao-seedance-2.0-mini"] as const;

export function arkAgentPlanModels(): readonly ModelDescriptor[] {
  // Existing text/image/video contract identities stay stable; these protocols
  // have not changed when adding independently versioned speech/embedding models.
  const common = { adapter: ARK_AGENT_PLAN_ADAPTER, provider_id: ARK_AGENT_PLAN_ID, version: "2026-10-27", verified: true };
  return [
    ...textModels.map(([model_id, context_window_tokens]) => modelDescriptorSchema.parse({
      ...common, model_id, context_window_tokens, capabilities: ["text"], input_modalities: ["text"], output_modalities: ["text", "json"],
      parameter_schema: { type: "object", properties: {}, additionalProperties: false },
    })),
    ...imageModels.map(model_id => modelDescriptorSchema.parse({
      ...common, model_id, capabilities: ["image"], input_modalities: ["text", "image"], output_modalities: ["image"], parameter_schema: agentPlanImageParameterValidator.parameter_schema,
    })),
    ...videoModels.map(model_id => modelDescriptorSchema.parse({
      ...common, model_id, capabilities: ["video"], input_modalities: ["text", "image", "audio"], output_modalities: ["video"], parameter_schema: agentPlanVideoParameterValidator(model_id).parameter_schema,
    })),
    ...([
      { model_id: "doubao-seed-tts-2.0", capabilities: ["speech"], input_modalities: ["text"], output_modalities: ["audio"] },
      { model_id: "doubao-seed-asr-2.0", capabilities: ["transcription"], input_modalities: ["audio"], output_modalities: ["text"] },
      { model_id: "doubao-embedding-vision", capabilities: ["embedding"], input_modalities: ["text"], output_modalities: ["json"] },
    ] as const).map(model => modelDescriptorSchema.parse({
      ...common,
      ...model,
      version: ARK_AGENT_PLAN_CATALOG_VERSION,
      parameter_schema: { type: "object", properties: {}, additionalProperties: false },
    })),
  ];
}

export function arkAgentPlanTemplate(): ProviderTemplate {
  return providerTemplateSchema.parse({
    template_id: ARK_AGENT_PLAN_ID, template_version: 1, provider_id: ARK_AGENT_PLAN_ID,
    display_name: "火山方舟 Agent Plan", capabilities: ["text", "image", "video", "speech", "transcription", "embedding"], invocation_scopes: ["agent-interactive", "direct"],
    model_catalog: { mode: "refreshable", max_models: 10000, descriptor_source: "pinned" },
    editable_fields: [
      { kind: "enum", name: "base_path", default: ARK_AGENT_PLAN_BASE_PATH, options: [ARK_AGENT_PLAN_BASE_PATH] },
      { kind: "enum", name: "model_catalog_edition", default: "personal", options: ["personal", "enterprise"] },
      { kind: "integer", name: "concurrency", minimum: 1, maximum: 64 },
      { kind: "integer", name: "total_timeout_ms", minimum: 30_000, maximum: 600_000 },
    ],
    profile_defaults: {
      adapter: ARK_AGENT_PLAN_ADAPTER, credential_kind: "bearer", enabled: false,
      endpoint: { kind: "https", origin: ARK_AGENT_PLAN_ORIGIN, proxy: null },
      limits: { concurrency: 2, connect_timeout_ms: 5_000, first_byte_timeout_ms: 120_000, idle_timeout_ms: 120_000, max_attempts: 3, retry_base_delay_ms: 250, retry_max_delay_ms: 5_000, total_timeout_ms: 600_000 },
      models: arkAgentPlanModels(), result_origins: [],
    },
  });
}

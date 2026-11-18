import { safeProviderProfileV4Schema, type SafeProviderProfileV4, modelDescriptorSchema, providerTemplateSchema, providerRequestTimeoutPolicy, type ModelDescriptor, type ProviderTemplate } from "@onepix/model-ports";
import { canonicalProviderJson } from "../core/canonical-json.js";
import { createDirectMediaModelBinding, createDirectMediaProtocolBinding } from "../direct-media/index.js";
import { WAVE_SPEED_MODEL_IDS, waveSpeedParameterValidator } from "./schemas.js";
export const WAVE_SPEED_ADAPTER = Object.freeze({
  id: "wavespeed-avatar",
  version: "1.0.0"
} as const);
export const WAVE_SPEED_VERSION = "2026-11-05";
export function waveSpeedModels(): readonly ModelDescriptor[] {
  return Object.freeze(WAVE_SPEED_MODEL_IDS.map(model_id => Object.freeze(modelDescriptorSchema.parse({
    adapter: WAVE_SPEED_ADAPTER,
    provider_id: "wavespeed",
    version: WAVE_SPEED_VERSION,
    verified: true,
    capabilities: ["video"],
    input_modalities: ["text", "image", "audio"],
    output_modalities: ["video"],
    model_id,
    parameter_schema: waveSpeedParameterValidator(model_id).parameter_schema
  }))));
}
export function waveSpeedTemplate(): ProviderTemplate {
  return providerTemplateSchema.parse({
    template_id: "wavespeed",
    template_version: 1,
    provider_id: "wavespeed",
    display_name: "WaveSpeed",
    capabilities: ["video"],
    invocation_scopes: ["agent-interactive", "direct"],
    model_catalog: { descriptor_source: "pinned", max_models: 10_000, mode: "manual" },
    editable_fields: [{
      kind: "origin",
      name: "origin"
    }, {
      kind: "integer",
      name: "concurrency",
      minimum: 1,
      maximum: 64
    }, {
      kind: "integer",
      name: "total_timeout_ms",
      minimum: 30_000,
      maximum: providerRequestTimeoutPolicy.max_ms
    }],
    profile_defaults: {
      adapter: WAVE_SPEED_ADAPTER,
      credential_kind: "bearer",
      enabled: false,
      endpoint: {
        kind: "https",
        origin: "https://api.wavespeed.ai",
        proxy: null
      },
      limits: {
        concurrency: 2,
        connect_timeout_ms: 5_000,
        first_byte_timeout_ms: providerRequestTimeoutPolicy.default_ms,
        idle_timeout_ms: providerRequestTimeoutPolicy.default_ms,
        max_attempts: 3,
        retry_base_delay_ms: 2_000,
        retry_max_delay_ms: 10_000,
        total_timeout_ms: providerRequestTimeoutPolicy.default_ms
      },
      models: waveSpeedModels(),
      result_origins: ["https://static.wavespeed.ai"]
    }
  });
}
export function assertWaveSpeedProfile(value: SafeProviderProfileV4): SafeProviderProfileV4 {
  const profile = safeProviderProfileV4Schema.parse(value) as SafeProviderProfileV4;
  const supported = new Map(waveSpeedModels().map((model) => [model.model_id, model]));
  const uniqueModels = new Set(profile.models.map((model) => model.model_id));
  if (
    profile.provider_id !== "wavespeed" || profile.template_id !== "wavespeed" || profile.template_version !== 1 ||
    canonicalProviderJson(profile.adapter) !== canonicalProviderJson(WAVE_SPEED_ADAPTER) ||
    profile.credential_kind !== "bearer" || profile.endpoint.kind !== "https" ||
    (profile.enabled && profile.credential_ref === undefined) || Object.keys(profile.config).length !== 0 ||
    profile.models.length !== uniqueModels.size ||
    profile.models.some((model) => {
      const descriptor = supported.get(model.model_id);
      return descriptor === undefined || canonicalProviderJson(model) !== canonicalProviderJson(descriptor);
    })
  ) throw new TypeError("WaveSpeed profile is invalid");
  return profile;
}
export function createWaveSpeedBindings(value: SafeProviderProfileV4) {
  const profile = assertWaveSpeedProfile(value);
  return Object.freeze(profile.models.map(model => createDirectMediaModelBinding({
    model,
    profile_id: profile.profile_id,
    parameters: waveSpeedParameterValidator(model.model_id),
    protocol: createDirectMediaProtocolBinding({
      adapter: WAVE_SPEED_ADAPTER,
      provider_id: "wavespeed",
      model_id: model.model_id,
      model_version: WAVE_SPEED_VERSION,
      capability: "video",
      input_roles: ["first_frame", "driving_audio_left", "driving_audio_right"],
      operation: "wavespeed-avatar",
      output_policy: "wavespeed-managed",
      protocol: "wavespeed-avatar-v3-async",
      submission: "async-task",
      supports_cancel: false,
      version: "1.0.0"
    })
  })));
}

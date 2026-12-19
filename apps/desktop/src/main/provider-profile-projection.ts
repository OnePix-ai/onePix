import { rendererProviderProfileSchema, type RendererProviderProfile } from "@onepix/contracts";
import { isProviderModelAvailableForScope, type ProviderCapability, type ProviderTemplate, type SafeProviderProfileV4 } from "@onepix/model-ports";
import { resolveModelCapability, modelCapabilityFingerprint, modelImageProbeState, modelPlanningConfigurations } from "@onepix/provider-adapters";
import {
  directMediaOutputPolicyRuleManifest,
  runningHubReviewedOutputOrigins,
  type DirectMediaOutputPolicyId,
} from "@onepix/resources";

const resultDownloadBindings = new Map<string, {
  readonly capabilities: readonly ProviderCapability[];
  readonly policyId: DirectMediaOutputPolicyId;
}>([
  ["aliyun-token-plan", { capabilities: ["image", "video", "speech"], policyId: "dashscope-managed" }],
  ["dashscope", { capabilities: ["image", "video", "speech"], policyId: "dashscope-managed" }],
  ["kling", { capabilities: ["video"], policyId: "kling-managed" }],
  ["volcengine-agent-plan", { capabilities: ["video"], policyId: "ark-managed" }],
  ["volcengine-ark", { capabilities: ["video"], policyId: "ark-managed" }],
  ["wavespeed", { capabilities: ["video"], policyId: "wavespeed-managed" }],
]);

export function sanitizeProviderProfileForRenderer(
  profile: SafeProviderProfileV4,
  template: ProviderTemplate,
  connectionMode?: "local-validation" | "remote-safe",
): RendererProviderProfile {
  if (
    template.template_id !== profile.template_id ||
    template.template_version !== profile.template_version ||
    template.provider_id !== profile.provider_id
  ) {
    throw new TypeError("Provider profile template projection is invalid");
  }
  const {
    config: _config,
    credential_ref: credentialRef,
    model_catalog_credential_ref: catalogCredentialRef,
    ...safeFields
  } = profile;
  const editableConfig = Object.fromEntries(template.editable_fields.flatMap((field) =>
    field.kind !== "origin" &&
      field.kind !== "model-id" &&
      field.name !== "base_path" &&
      !(field.kind === "enum" && field.name === "progress") &&
      !(field.kind === "integer" && isLimitName(field.name)) &&
      Object.hasOwn(profile.config, field.name)
      ? [[field.name, profile.config[field.name]]]
      : []
  ));
  const editableLimits = Object.fromEntries(template.editable_fields.flatMap((field) =>
    field.kind === "integer" && isLimitName(field.name)
      ? [[field.name, profile.limits[field.name]]]
      : []
  ));
  const resultSources = resultSourcesForProfile(profile, template);
  return rendererProviderProfileSchema.parse({
    ...safeFields,
    models: profile.models.map(model => ({
      ...model,
      planning_configurations: modelPlanningConfigurations(profile, model),
      planning_capability: resolveModelCapability(profile, model, "json_object"),
      image_probe_state: modelImageProbeState(profile, model),
      planning_verification_key: modelCapabilityFingerprint(profile, model),
    })),
    ...(connectionMode === undefined ? {} : { connection_mode: connectionMode }),
    credential_configured: credentialRef !== undefined,
    ...(profile.provider_id === "volcengine-agent-plan" ? { model_catalog_credential_configured: catalogCredentialRef !== undefined } : {}),
    ...(profile.template_id === "alibaba-qwen"
      ? { bailian_chat_protocol: profile.config.base_path === "/api/v1" ? "dashscope" : "openai" } : {}),
    editable_config: editableConfig,
    editable_limits: editableLimits,
    ...(resultSources === undefined ? {} : { result_sources: resultSources }),
  });
}

function resultSourcesForProfile(
  profile: SafeProviderProfileV4,
  template: ProviderTemplate,
): RendererProviderProfile["result_sources"] {
  if (profile.endpoint.kind !== "https") return undefined;
  if (profile.provider_id === "runninghub") {
    return { origins: [...runningHubReviewedOutputOrigins], provider_managed: false };
  }

  const binding = resultDownloadBindings.get(profile.provider_id);
  if (!binding || !profile.models.some((model) =>
    model.verified && isProviderModelAvailableForScope(profile, model.model_id, "direct") &&
    model.capabilities.some((capability) => binding.capabilities.includes(capability))
  )) return undefined;

  const rule = directMediaOutputPolicyRuleManifest[binding.policyId];
  const waveSpeed = binding.policyId === "wavespeed-managed";
  const origins = new Set([
    ...(rule.allow_endpoint_origin ? [profile.endpoint.origin] : []),
    ...(rule.allow_configured_origins ? profile.result_origins : []),
    // The WaveSpeed template declares its exact reviewed CDN origin.
    ...(waveSpeed ? template.profile_defaults.result_origins : []),
  ]);
  return {
    origins: [...origins].sort(),
    provider_managed: !waveSpeed && rule.host_rules.length > 0,
  };
}

function isLimitName(
  name: string,
): name is keyof SafeProviderProfileV4["limits"] {
  return [
    "concurrency",
    "connect_timeout_ms",
    "first_byte_timeout_ms",
    "idle_timeout_ms",
    "max_attempts",
    "retry_base_delay_ms",
    "retry_max_delay_ms",
    "total_timeout_ms",
  ].includes(name);
}

import { rendererProviderProfileSchema, type RendererProviderProfile } from "@onepix/contracts";
import type { ProviderTemplate, SafeProviderProfileV4 } from "@onepix/model-ports";
import { resolveModelCapability, modelCapabilityFingerprint, modelPlanningConfigurations } from "@onepix/provider-adapters";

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
  return rendererProviderProfileSchema.parse({
    ...safeFields,
    models: profile.models.map(model => ({
      ...model,
      planning_configurations: modelPlanningConfigurations(profile, model),
      planning_capability: resolveModelCapability(profile, model, "json_object"),
      planning_verification_key: modelCapabilityFingerprint(profile, model),
    })),
    ...(connectionMode === undefined ? {} : { connection_mode: connectionMode }),
    credential_configured: credentialRef !== undefined,
    ...(profile.provider_id === "volcengine-agent-plan" ? { model_catalog_credential_configured: catalogCredentialRef !== undefined } : {}),
    editable_config: editableConfig,
    editable_limits: editableLimits,
  });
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

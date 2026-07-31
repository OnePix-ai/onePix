import {
  isSensitiveSettingKey,
  rendererProviderProfileSchema,
  type RendererProviderProfile,
} from "@onepix/contracts";
import type { SafeProviderProfile } from "@onepix/model-ports";

export function sanitizeSettingsForRenderer(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sanitizeSettingsForRenderer);
  }
  if (!isPlainRecord(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !isSensitiveSettingKey(key))
      .map(([key, nested]) => [key, sanitizeSettingsForRenderer(nested)]),
  );
}

export { isSensitiveSettingKey };

export function sanitizeProviderProfileForRenderer(
  profile: SafeProviderProfile,
): RendererProviderProfile {
  const { credential_ref: credentialRef, endpoint, ...safeFields } = profile;
  return rendererProviderProfileSchema.parse({
    ...safeFields,
    credential_configured: credentialRef !== undefined,
    endpoint,
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

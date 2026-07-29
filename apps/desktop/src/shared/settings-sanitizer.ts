import {
  rendererProviderProfileSchema,
  type RendererProviderProfile,
} from "@onepix/contracts";
import type { SafeProviderProfile } from "@onepix/model-ports";

const credentialPresenceKeys = new Set(["api_key_configured"]);
const sensitiveKeyParts = [
  "authorization",
  "bearer",
  "cookie",
  "setcookie",
  "apikey",
  "accesskey",
  "privatekey",
  "credential",
  "password",
  "secret",
  "token",
] as const;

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

export function isSensitiveSettingKey(key: string): boolean {
  if (credentialPresenceKeys.has(key)) {
    return false;
  }
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/gu, "");
  return sensitiveKeyParts.some((part) => normalized.includes(part));
}

export function sanitizeProviderProfileForRenderer(
  profile: SafeProviderProfile,
): RendererProviderProfile {
  const { credential_ref: credentialRef, ...safeFields } = profile;
  return rendererProviderProfileSchema.parse({
    ...safeFields,
    credential_configured: credentialRef !== undefined,
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

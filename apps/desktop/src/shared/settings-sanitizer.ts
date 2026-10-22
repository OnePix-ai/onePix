import {
  isSensitiveSettingKey,
} from "@onepix/contracts";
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

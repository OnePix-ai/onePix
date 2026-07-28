function isArrayIndex(key: string): boolean {
  const index = Number(key);
  return Number.isInteger(index) && index >= 0 && index < 2 ** 32 - 1 && String(index) === key;
}

function canonicalArray(value: readonly unknown[], ancestors: Set<object>): string {
  if (Object.getPrototypeOf(value) !== Array.prototype || Object.getOwnPropertySymbols(value).length > 0) {
    throw new TypeError("Canonical JSON accepts only plain arrays");
  }

  const properties = Object.getOwnPropertyNames(value);
  for (const key of properties) {
    if (key === "length") continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!isArrayIndex(key) || descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
      throw new TypeError("Canonical JSON accepts only dense data arrays");
    }
  }

  const items: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (descriptor === undefined || !("value" in descriptor)) {
      throw new TypeError("Canonical JSON rejects sparse arrays");
    }
    items.push(canonicalize(descriptor.value, ancestors));
  }
  return `[${items.join(",")}]`;
}

function canonicalRecord(value: Record<string, unknown>, ancestors: Set<object>): string {
  const prototype = Object.getPrototypeOf(value);
  if ((prototype !== Object.prototype && prototype !== null) || Object.getOwnPropertySymbols(value).length > 0) {
    throw new TypeError("Canonical JSON accepts only plain records");
  }

  const keys = Object.getOwnPropertyNames(value).sort();
  const properties: string[] = [];
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
      throw new TypeError("Canonical JSON accepts only enumerable data records");
    }
    properties.push(`${JSON.stringify(key)}:${canonicalize(descriptor.value, ancestors)}`);
  }
  return `{${properties.join(",")}}`;
}

function canonicalize(value: unknown, ancestors: Set<object>): string {
  if (value === null) return "null";
  if (typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("Canonical JSON rejects non-finite numbers");
    }
    return JSON.stringify(value);
  }
  if (typeof value !== "object") {
    throw new TypeError("Canonical JSON accepts only JSON values");
  }
  if (ancestors.has(value)) {
    throw new TypeError("Canonical JSON rejects cycles");
  }

  ancestors.add(value);
  try {
    return Array.isArray(value)
      ? canonicalArray(value, ancestors)
      : canonicalRecord(value as Record<string, unknown>, ancestors);
  } finally {
    ancestors.delete(value);
  }
}

export function canonicalProviderJson(value: unknown): string {
  return canonicalize(value, new Set());
}

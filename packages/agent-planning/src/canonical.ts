import {
  preflightSafeJsonValue,
  type JsonPreflightOptions,
  type JsonValue,
} from "@onepix/agent-contracts";

const MAX_CANONICAL_JSON_BYTES = 2 * 1_024 * 1_024;

const canonicalSafetyOptions: JsonPreflightOptions = {
  maxArrayItems: 16_384,
  maxDepth: 128,
  maxNodes: 131_072,
  maxObjectKeys: 4_096,
  maxSerializedBytes: MAX_CANONICAL_JSON_BYTES,
  maxStringBytes: MAX_CANONICAL_JSON_BYTES,
};

function canonicalJsonValue(value: JsonValue): string {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJsonValue).join(",")}]`;
  }
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJsonValue(value[key] as JsonValue)}`)
    .join(",")}}`;
}

export function canonicalJson(value: unknown): string {
  const snapshot = preflightSafeJsonValue(value, canonicalSafetyOptions);
  if (!snapshot.ok) {
    const first = snapshot.issues[0];
    const location = first?.path.length === 0 ? "root" : first?.path.join(".");
    throw new Error(
      `Invalid canonical JSON input: ${first?.message ?? "unknown issue"} at ${location ?? "root"}`,
    );
  }
  return canonicalJsonValue(snapshot.value);
}

export async function canonicalSha256(value: unknown): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonicalJson(value)),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

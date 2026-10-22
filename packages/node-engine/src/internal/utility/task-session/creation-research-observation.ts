import { isSecretBearingKey, isSecretBearingString, type JsonValue } from "@onepix/agent-contracts";

/** Project a structurally bounded owner receipt into history; never alter its durable original. */
export function projectResearchEvidence(value: JsonValue): JsonValue {
  if (typeof value === "string") return isSecretBearingString(value) ? "[redacted]" : value;
  if (Array.isArray(value)) return value.map(projectResearchEvidence);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !isSecretBearingKey(key) && !["__proto__", "constructor", "prototype"].includes(key))
    .map(([key, child]) => [key, projectResearchEvidence(child)]));
}

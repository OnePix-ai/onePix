import { portableJsonSchemaSchema, type PortableJsonSchema } from "./json-schema.js";
import type { JsonValue } from "./safety.js";
import { z, type ZodType } from "zod";

const allowedKeywords = new Set([
  "$schema", "type", "title", "description", "properties", "required",
  "additionalProperties", "oneOf", "anyOf", "items", "enum", "const",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
  "minLength", "maxLength", "pattern", "format", "minItems", "maxItems",
]);

export function portableJsonSchemaFromZod(schema: ZodType): PortableJsonSchema {
  if (!(schema instanceof z.ZodType)) throw new Error("Agent command input schema is invalid");
  const generated = z.toJSONSchema(schema, { io: "input", reused: "inline", unrepresentable: "any" });
  return portableJsonSchemaSchema.parse(projectPortableSchema(generated));
}

function projectPortableSchema(value: unknown): Readonly<Record<string, JsonValue>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  const output: Record<string, JsonValue> = {};
  for (const [key, nested] of Object.entries(source)) {
    if (!allowedKeywords.has(key)) continue;
    if (key === "properties" && nested !== null && typeof nested === "object" && !Array.isArray(nested)) {
      output.properties = Object.fromEntries(Object.entries(nested as Record<string, unknown>)
        .map(([name, child]) => [name, projectPortableSchema(child)]));
    } else if (key === "additionalProperties" && nested !== null && typeof nested === "object" && !Array.isArray(nested)) {
      output.additionalProperties = projectPortableSchema(nested);
    } else if (key === "items") {
      output.items = projectPortableSchema(nested);
    } else if ((key === "oneOf" || key === "anyOf") && Array.isArray(nested)) {
      output[key] = nested.map((entry) => projectPortableSchema(entry));
    } else {
      const parsed = jsonValue(nested);
      if (parsed !== undefined) output[key] = parsed;
    }
  }
  return output;
}

function jsonValue(value: unknown): JsonValue | undefined {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    const nested = value.map(jsonValue);
    if (nested.some((entry) => entry === undefined)) return undefined;
    return nested as JsonValue[];
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).map(([key, nested]) => [key, jsonValue(nested)] as const);
    if (entries.some(([, nested]) => nested === undefined)) return undefined;
    return Object.fromEntries(entries) as JsonValue;
  }
  return undefined;
}

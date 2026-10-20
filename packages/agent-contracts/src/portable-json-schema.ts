import { portableJsonSchemaSchema, type PortableJsonSchema } from "./json-schema.js";
import type { JsonValue } from "./safety.js";
import { z, type ZodType } from "zod";

const allowedKeywords = new Set([
  "$defs", "$ref", "$schema", "type", "title", "description", "properties", "required",
  "additionalProperties", "oneOf", "anyOf", "items", "enum", "const",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
  "minLength", "maxLength", "pattern", "format", "minItems", "maxItems",
]);

export function portableJsonSchemaFromZod(schema: ZodType, options:{readonly reuseDefinitions?:boolean}={}): PortableJsonSchema {
  if (!(schema instanceof z.ZodType)) throw new Error("Agent command input schema is invalid");
  const generated = z.toJSONSchema(schema, { io: "input", reused: options.reuseDefinitions?"ref":"inline", unrepresentable: "any" });
  return portableJsonSchemaSchema.parse(projectPortableSchema(options.reuseDefinitions?inlinePrimitiveDefinitions(generated):generated));
}

/** Keep repeated structures shared; tiny scalar definitions only inflate the closed map. */
function inlinePrimitiveDefinitions(raw:Record<string,unknown>):Record<string,unknown>{
 const definitions=raw.$defs as Record<string,Record<string,unknown>>|undefined;if(!definitions)return raw;
 const leaves=new Map(Object.entries(definitions).filter(([,value])=>value&&typeof value==="object"&&!Array.isArray(value)&&!["object","array"].includes(String(value.type))&&!Object.keys(value).some(key=>["$ref","oneOf","anyOf","properties","items","additionalProperties"].includes(key))));
 const project=(value:unknown):unknown=>{
  if(Array.isArray(value))return value.map(project);
  if(!value||typeof value!=="object")return value;
  const object=value as Record<string,unknown>,ref=typeof object.$ref==="string"&&object.$ref.startsWith("#/$defs/")?leaves.get(object.$ref.slice(8)):undefined;
  return Object.fromEntries(Object.entries(ref?{...ref,...Object.fromEntries(Object.entries(object).filter(([key])=>key!=="$ref"))}:object).map(([key,child])=>[key,project(child)]));
 };
 const result=project(raw) as Record<string,unknown>,retained=Object.fromEntries(Object.entries(definitions).filter(([name])=>!leaves.has(name)).map(([name,schema])=>[name,project(schema)]));
 if(Object.keys(retained).length)result.$defs=retained;else delete result.$defs;return result;
}

function projectPortableSchema(value: unknown): Readonly<Record<string, JsonValue>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  const output: Record<string, JsonValue> = {};
  for (const [key, nested] of Object.entries(source)) {
    if (!allowedKeywords.has(key)) continue;
    if ((key === "properties"||key==="$defs") && nested !== null && typeof nested === "object" && !Array.isArray(nested)) {
      output[key] = Object.fromEntries(Object.entries(nested as Record<string, unknown>)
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

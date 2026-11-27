import { MAX_PORTABLE_JSON_SCHEMA_KEYS, portableJsonSchemaSchema, type PortableJsonSchema } from "./json-schema.js";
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
  const projected = projectJsonData(projectPortableSchema(options.reuseDefinitions ? inlinePrimitiveDefinitions(generated) : generated));
  return portableJsonSchemaSchema.parse(options.reuseDefinitions ? inlineSingleUseDefinitions(projected) : projected);
}

/** Zod also emits definitions for optional and refined wrappers used at just one location. */
function inlineSingleUseDefinitions(raw: PortableJsonSchema): PortableJsonSchema {
  const definitions = raw.$defs as Record<string, JsonValue> | undefined;
  if (!definitions || Object.keys(definitions).length <= MAX_PORTABLE_JSON_SCHEMA_KEYS) return raw;
  const localDefinitions = definitions;
  const prefix = "#/$defs/";
  const uses = new Map<string, number>();
  const inlined = new Set<string>();
  const active = new Set<string>();
  const nameOf = (object: Readonly<Record<string, JsonValue>>) =>
    typeof object.$ref === "string" && object.$ref.startsWith(prefix) ? object.$ref.slice(prefix.length) : undefined;
  function count(value: JsonValue): void {
    if (Array.isArray(value)) { value.forEach(count); return; }
    if (!value || typeof value !== "object") return;
    const name = nameOf(value);
    if (name !== undefined) uses.set(name, (uses.get(name) ?? 0) + 1);
    Object.values(value).forEach(count);
  }
  function inline(value: JsonValue): JsonValue {
    if (Array.isArray(value)) return value.map(inline);
    if (!value || typeof value !== "object") return value;
    const name = nameOf(value);
    if (name !== undefined && Object.keys(value).length === 1 && uses.get(name) === 1 &&
        Object.hasOwn(localDefinitions, name) && !active.has(name)) {
      active.add(name);
      const result = inline(localDefinitions[name]!);
      active.delete(name);
      inlined.add(name);
      return result;
    }
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, inline(child)]));
  }
  const { $defs: _definitions, ...body } = raw;
  count(raw);
  const result = inline(body) as PortableJsonSchema;
  const retained = Object.fromEntries(Object.entries(localDefinitions).map(([name, value]) => [name, inline(value)] as const)
    .filter(([name]) => !inlined.has(name)));
  return Object.keys(retained).length ? { ...result, $defs: retained } : result;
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

/** Zod's JSON *data* union is precisely any JSON value. This does not authorize recursive caller schemas. */
function projectJsonData(raw:Readonly<Record<string,JsonValue>>):Readonly<Record<string,JsonValue>> {
 const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value),keys=(value:Record<string,unknown>,expected:string[])=>Object.keys(value).sort().join("/")===expected.sort().join("/");
 const isJson=(value:unknown,self:string)=>{
  if(!object(value)||!keys(value,["anyOf"])||!Array.isArray(value.anyOf)||value.anyOf.length!==6)return false;const branches=new Map(value.anyOf.filter(object).map(row=>[row.type,row]));if(branches.size!==6)return false;
  for(const type of ["string","number","boolean","null"]){const row=branches.get(type);if(!row||!keys(row,["type"]))return false;}
  const array=branches.get("array"),record=branches.get("object"),ref=(value:unknown)=>object(value)&&keys(value,["$ref"])&&value.$ref===self;
  return !!array&&keys(array,["type","items"])&&ref(array.items)&&!!record&&keys(record,["type","additionalProperties"])&&ref(record.additionalProperties);
 };
 if(isJson(raw,"#"))return{};
 const definitions=object(raw.$defs)?raw.$defs:{},json=new Set(Object.entries(definitions).filter(([name,value])=>isJson(value,`#/$defs/${name}`)).map(([name])=>`#/$defs/${name}`));if(!json.size)return raw;
 const visit=(value:JsonValue):JsonValue=>{if(Array.isArray(value))return value.map(visit);if(!object(value))return value as JsonValue;const result:Record<string,JsonValue>={};for(const [key,child]of Object.entries(value)){if(key==="$ref"&&typeof child==="string"&&json.has(child))continue;if(key==="$defs"&&object(child)){const retained=Object.fromEntries(Object.entries(child).filter(([name])=>!json.has(`#/$defs/${name}`)).map(([name,nested])=>[name,visit(nested as JsonValue)]));if(Object.keys(retained).length)result.$defs=retained;}else result[key]=visit(child as JsonValue);}return result;};
 return visit(raw as JsonValue) as Readonly<Record<string,JsonValue>>;
}

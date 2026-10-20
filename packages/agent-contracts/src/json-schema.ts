import { z } from "zod";

import {
  addPreflightIssues,
  canonicalJsonValue,
  preflightJsonValue,
  type JsonValue,
} from "./safety.js";

export const MAX_PORTABLE_JSON_SCHEMA_BYTES = 256 * 1_024;
export const MAX_PORTABLE_JSON_SCHEMA_DEPTH = 64;
export const MAX_PORTABLE_JSON_SCHEMA_RAW_DEPTH = 192;
export const MAX_PORTABLE_JSON_SCHEMA_ARRAY_ITEMS = 1_024;
export const MAX_PORTABLE_JSON_SCHEMA_KEYS = 256;
export const MAX_PORTABLE_JSON_SCHEMA_NODES = 8_192;

const allowedKeywords = new Set([
  "$defs", "$ref", "$schema",
  "type",
  "title",
  "description",
  "properties",
  "required",
  "additionalProperties",
  "oneOf",
  "anyOf",
  "items",
  "enum",
  "const",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "format",
  "minItems",
  "maxItems",
]);
const schemaTypes = new Set(["array", "boolean", "integer", "null", "number", "object", "string"]);
const allowedFormats = new Set(["date-time", "uri", "uuid"]);
const allowedSchemaDialects = new Set([
  "https://json-schema.org/draft/2020-12/schema",
  "https://json-schema.org/draft/2019-09/schema",
]);

type Issue = { readonly message: string; readonly path: readonly (string | number)[] };

export type PortableJsonSchema = Readonly<Record<string, JsonValue>>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return false;
  }
  return Object.values(Object.getOwnPropertyDescriptors(value)).every(
    (descriptor) => "value" in descriptor,
  );
}

function addIssue(issues: Issue[], message: string, path: readonly (string | number)[]): void {
  issues.push({ message, path });
}

function getNumber(schema: Record<string, unknown>, key: string, issues: Issue[], path: readonly (string | number)[]): number | undefined {
  const value = schema[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    addIssue(issues, `${key} must be a finite number`, [...path, key]);
    return undefined;
  }
  return value;
}

function validateBounds(schema: Record<string, unknown>, issues: Issue[], path: readonly (string | number)[]): void {
  const minimum = getNumber(schema, "minimum", issues, path);
  const maximum = getNumber(schema, "maximum", issues, path);
  const exclusiveMinimum = getNumber(schema, "exclusiveMinimum", issues, path);
  const exclusiveMaximum = getNumber(schema, "exclusiveMaximum", issues, path);
  const multipleOf = getNumber(schema, "multipleOf", issues, path);
  for (const key of ["minLength", "maxLength", "minItems", "maxItems"] as const) {
    const value = getNumber(schema, key, issues, path);
    if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
      addIssue(issues, `${key} must be a non-negative integer`, [...path, key]);
    }
  }
  if (multipleOf !== undefined && multipleOf <= 0) {
    addIssue(issues, "multipleOf must be greater than zero", [...path, "multipleOf"]);
  }
  if (minimum !== undefined && maximum !== undefined && minimum > maximum) {
    addIssue(issues, "minimum cannot exceed maximum", path);
  }
  if (exclusiveMinimum !== undefined && exclusiveMaximum !== undefined && exclusiveMinimum >= exclusiveMaximum) {
    addIssue(issues, "exclusiveMinimum must be lower than exclusiveMaximum", path);
  }
  if (minimum !== undefined && exclusiveMaximum !== undefined && minimum >= exclusiveMaximum) {
    addIssue(issues, "minimum must be lower than exclusiveMaximum", path);
  }
  if (exclusiveMinimum !== undefined && maximum !== undefined && exclusiveMinimum >= maximum) {
    addIssue(issues, "exclusiveMinimum must be lower than maximum", path);
  }
  if (typeof schema.minLength === "number" && typeof schema.maxLength === "number" && schema.minLength > schema.maxLength) {
    addIssue(issues, "minLength cannot exceed maxLength", path);
  }
  if (typeof schema.minItems === "number" && typeof schema.maxItems === "number" && schema.minItems > schema.maxItems) {
    addIssue(issues, "minItems cannot exceed maxItems", path);
  }
}

function validateSchema(value: unknown, depth: number, path: readonly (string | number)[], issues: Issue[]): void {
  if (depth > MAX_PORTABLE_JSON_SCHEMA_DEPTH) {
    addIssue(issues, "Schema depth exceeds 64 levels", path);
    return;
  }
  if (!isPlainRecord(value)) {
    addIssue(issues, "Schemas must be plain JSON objects; boolean schemas are unsupported", path);
    return;
  }
  for (const key of Object.keys(value)) {
    if (!allowedKeywords.has(key)) {
      addIssue(issues, `Unsupported JSON Schema keyword: ${key}`, [...path, key]);
    }
  }
  if(value.$defs!==undefined){
    if(path.length||!isPlainRecord(value.$defs)||Object.keys(value.$defs).length===0)addIssue(issues,"Definitions must be a non-empty root map",[...path,"$defs"]);
    else for(const [name,child]of Object.entries(value.$defs)){
      if(!/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/u.test(name)||["__proto__","constructor","prototype"].includes(name))addIssue(issues,"Invalid local definition name",["$defs",name]);
      validateSchema(child,depth+1,["$defs",name],issues);
    }
  }
  if(value.$ref!==undefined&&(typeof value.$ref!=="string"||!/^#\/\$defs\/[A-Za-z_][A-Za-z0-9_.-]{0,127}$/u.test(value.$ref)))addIssue(issues,"Only closed local definition references are supported",[...path,"$ref"]);
  if (value.$schema !== undefined && (typeof value.$schema !== "string" || !allowedSchemaDialects.has(value.$schema))) {
    addIssue(issues, "$schema must name a supported JSON Schema dialect", [...path, "$schema"]);
  }
  if (value.type !== undefined && (typeof value.type !== "string" || !schemaTypes.has(value.type))) {
    addIssue(issues, "type must be a supported single JSON Schema type", [...path, "type"]);
  }
  for (const key of ["title", "description"] as const) {
    if (value[key] !== undefined && typeof value[key] !== "string") {
      addIssue(issues, `${key} must be a bounded string`, [...path, key]);
    }
  }
  if (value.additionalProperties !== undefined && typeof value.additionalProperties !== "boolean") {
    validateSchema(value.additionalProperties, depth + 1, [...path, "additionalProperties"], issues);
  }
  if (value.format !== undefined && (typeof value.format !== "string" || !allowedFormats.has(value.format))) {
    addIssue(issues, "format must be date-time, uri, or uuid", [...path, "format"]);
  }
  if (value.pattern !== undefined) {
    if (typeof value.pattern !== "string" || value.pattern.length > MAX_PORTABLE_JSON_SCHEMA_BYTES) {
      addIssue(issues, "pattern must be a bounded string", [...path, "pattern"]);
    } else {
      try {
        new RegExp(value.pattern, "u");
      } catch {
        addIssue(issues, "pattern must be a valid regular expression", [...path, "pattern"]);
      }
    }
  }
  if (value.required !== undefined) {
    if (!Array.isArray(value.required) || value.required.some((key) => typeof key !== "string" || key.length === 0)) {
      addIssue(issues, "required must be an array of non-empty strings", [...path, "required"]);
    } else if (new Set(value.required).size !== value.required.length) {
      addIssue(issues, "required cannot contain duplicate names", [...path, "required"]);
    }
  }
  if (value.enum !== undefined) {
    if (!Array.isArray(value.enum) || value.enum.length === 0) {
      addIssue(issues, "enum must be a non-empty JSON-safe array", [...path, "enum"]);
    } else {
      const seen = new Set<string>();
      for (const [enumIndex, enumValue] of value.enum.entries()) {
        const canonical = canonicalJsonValue(enumValue);
        if (seen.has(canonical)) {
          addIssue(issues, "enum values must be unique by JSON value", [...path, "enum", enumIndex]);
        }
        seen.add(canonical);
      }
    }
  }
  validateBounds(value, issues, path);
  for (const keyword of ["oneOf", "anyOf"] as const) {
    const alternatives = value[keyword];
    if (alternatives === undefined) continue;
    if (
      !Array.isArray(alternatives) ||
      alternatives.length === 0 ||
      alternatives.length > 64
    ) {
      addIssue(
        issues,
        `${keyword} must contain 1 to 64 schemas`,
        [...path, keyword],
      );
      continue;
    }
    alternatives.forEach((alternative, index) =>
      validateSchema(
        alternative,
        depth + 1,
        [...path, keyword, index],
        issues,
      ));
  }
  if (value.properties !== undefined) {
    if (!isPlainRecord(value.properties)) {
      addIssue(issues, "properties must be a plain object", [...path, "properties"]);
    } else {
      for (const [name, child] of Object.entries(value.properties)) {
        validateSchema(child, depth + 1, [...path, "properties", name], issues);
      }
    }
  }
  if (value.items !== undefined) {
    validateSchema(value.items, depth + 1, [...path, "items"], issues);
  }
}

/** No external resolution or expansion. Inspect each definition once and reject every cycle. */
function validateLocalReferences(root:unknown,issues:Issue[]){
 if(!isPlainRecord(root))return;const definitions=isPlainRecord(root.$defs)?root.$defs:{},edges=new Map<string,Set<string>>(),rootEdges=new Set<string>();
 const collect=(schema:unknown,path:readonly(string|number)[],into:Set<string>)=>{
  if(!isPlainRecord(schema))return;
  if(typeof schema.$ref==="string"&&/^#\/\$defs\/[A-Za-z_][A-Za-z0-9_.-]{0,127}$/u.test(schema.$ref)){
   const target=schema.$ref.slice(8);if(!Object.hasOwn(definitions,target))addIssue(issues,"Local schema reference is missing",[...path,"$ref"]);else into.add(target);
  }
  if(isPlainRecord(schema.properties))for(const [name,child]of Object.entries(schema.properties))collect(child,[...path,"properties",name],into);
  if(isPlainRecord(schema.additionalProperties))collect(schema.additionalProperties,[...path,"additionalProperties"],into);
  if(schema.items!==undefined)collect(schema.items,[...path,"items"],into);
  for(const kind of ["oneOf","anyOf"]as const)if(Array.isArray(schema[kind]))schema[kind].forEach((child,index)=>collect(child,[...path,kind,index],into));
 };
 collect(root,[],rootEdges);for(const [name,schema]of Object.entries(definitions)){const targets=new Set<string>();collect(schema,["$defs",name],targets);edges.set(name,targets);}
 const visiting=new Set<string>(),depths=new Map<string,number>();
 const depth=(name:string):number=>{
  if(visiting.has(name)){addIssue(issues,"Recursive schema references are unsupported",["$defs",name]);return 0;}
  const known=depths.get(name);if(known!==undefined)return known;
  visiting.add(name);let longest=1;for(const target of edges.get(name)??[])longest=Math.max(longest,1+depth(target));visiting.delete(name);depths.set(name,longest);
  if(longest>MAX_PORTABLE_JSON_SCHEMA_DEPTH)addIssue(issues,"Schema reference depth exceeds 64 levels",["$defs",name]);return longest;
 };
 for(const name of edges.keys())depth(name);
}

export const portableJsonSchemaSchema: z.ZodType<PortableJsonSchema> = z
  .unknown()
  .transform((value, context) => {
    const preflight = preflightJsonValue(value, {
      maxArrayItems: MAX_PORTABLE_JSON_SCHEMA_ARRAY_ITEMS,
      maxDepth: MAX_PORTABLE_JSON_SCHEMA_RAW_DEPTH,
      maxNodes: MAX_PORTABLE_JSON_SCHEMA_NODES,
      maxObjectKeys: MAX_PORTABLE_JSON_SCHEMA_KEYS,
      maxSerializedBytes: MAX_PORTABLE_JSON_SCHEMA_BYTES,
      maxStringBytes: MAX_PORTABLE_JSON_SCHEMA_BYTES,
    });
    if (!preflight.ok) {
      addPreflightIssues(context, preflight.issues);
      return z.NEVER;
    }
    return preflight.value;
  })
  .superRefine((value, context) => {
    const issues: Issue[] = [];
    validateSchema(value, 0, [], issues);
    validateLocalReferences(value,issues);
    for (const issue of issues) {
      context.addIssue({ code: "custom", message: issue.message, path: [...issue.path] });
    }
  })
  .transform((value) => value as PortableJsonSchema);

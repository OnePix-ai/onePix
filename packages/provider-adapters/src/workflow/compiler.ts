import { createHash } from "node:crypto";

import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

import { canonicalProviderJson } from "../core/canonical-json.mjs";
import type { StrictJsonRecord, StrictJsonValue, WorkflowDescriptor } from "@onepix/model-ports";
import type {
  ComfyUiCompileResult,
  ComfyUiWorkflowBundle,
  CompiledRunningHubWorkflowSource,
  RunningHubWorkflowSource,
  WorkflowInputBinding,
  WorkflowOutputBinding,
} from "./contracts.js";

export interface WorkflowJsonLimits {
  readonly max_depth: number;
  readonly max_record_properties: number;
  readonly max_source_bytes: number;
  readonly max_string_length: number;
  readonly top_level_graph_nodes: number;
  readonly total_array_items: number;
  readonly total_record_properties: number;
  readonly total_values: number;
}

export const workflowJsonLimits: WorkflowJsonLimits = Object.freeze({
  max_depth: 64,
  max_record_properties: 1_024,
  max_source_bytes: 4 * 1024 * 1024,
  max_string_length: 65_536,
  top_level_graph_nodes: 256,
  total_array_items: 40_000,
  total_record_properties: 40_000,
  total_values: 40_000,
});

const forbiddenKeys = new Set(["__proto__", "constructor", "prototype"]);
const markerPattern = /^\$(~)?([A-Za-z_][A-Za-z0-9_-]*)(?:\.(~)?([A-Za-z_][A-Za-z0-9_-]*))?(!)?(?::.*)?$/u;
const outputPattern = /^\$output\.([A-Za-z_][A-Za-z0-9_-]*)$/u;
const outputClasses: Readonly<Record<string, WorkflowOutputBinding["media_kind"]>> = {
  SaveAudio: "audio",
  SaveAudioMP3: "audio",
  SaveImage: "image",
  SaveVideo: "video",
  VHS_SaveAudio: "audio",
  VHS_SaveVideo: "video",
  VHS_VideoCombine: "video",
};
const comfyUiWorkflowBundleSchema = z.object({
  descriptor: z.object({
    adapter: z.object({ id: z.string(), version: z.string() }).strict(),
    capabilities: z.array(z.enum(["image", "video", "speech"])).min(1),
    digest: z.string().regex(/^[a-f0-9]{64}$/u),
    display_name: z.string().min(1),
    model_id: z.string().min(1),
    parameter_schema: z.record(z.string(), z.unknown()),
    provider_id: z.string().min(1),
    supports_cancel: z.boolean(),
    version: z.string().min(1),
    workflow_id: z.string().regex(/^[a-z][a-z0-9-]{0,127}$/u),
  }).strict(),
  graph: z.record(z.string(), z.unknown()),
  inputs: z.array(z.object({
    input_field: z.string(), node_id: z.string(), parameter: z.string(), required: z.boolean(),
    source: z.enum(["artifact", "parameter", "resource"]),
  }).strict()),
  kind: z.literal("comfyui"),
  outputs: z.array(z.object({
    media_kind: z.enum(["image", "video", "audio"]), node_id: z.string(), output: z.string(),
  }).strict()).min(1),
}).strict();

export interface WorkflowSource {
  readonly path: string;
  readonly text: string;
}

interface WorkflowJsonCounters {
  array_items: number;
  record_properties: number;
  values: number;
}

export function parseJsonWithoutDuplicateKeys(text: string, label: string): unknown {
  try {
    return parseWithoutDuplicateKeys(text, false);
  } catch (error) {
    throw new TypeError(`${label} has duplicate or invalid JSON keys: ${String(error)}`);
  }
}

export function assertWorkflowSourceBytes(text: string, maxBytes = workflowJsonLimits.max_source_bytes): void {
  if (Buffer.byteLength(text, "utf8") > maxBytes) throw new TypeError("Workflow source exceeds byte bound");
}

export function assertWorkflowJsonBounds(
  value: unknown,
  limits: WorkflowJsonLimits = workflowJsonLimits,
): void {
  const counters: WorkflowJsonCounters = { array_items: 0, record_properties: 0, values: 0 };
  const visit = (nested: unknown, depth: number): void => {
    counters.values += 1;
    if (counters.values > limits.total_values) throw new TypeError("Workflow source exceeds total values bound");
    if (depth > limits.max_depth) throw new TypeError("Workflow source exceeds nesting depth bound");
    if (typeof nested === "string") {
      if (nested.length > limits.max_string_length) throw new TypeError("Workflow source exceeds string length bound");
      return;
    }
    if (nested === null || typeof nested === "boolean" || typeof nested === "number") return;
    if (typeof nested !== "object") throw new TypeError("Workflow source contains a non-JSON value");
    if (Array.isArray(nested)) {
      counters.array_items += nested.length;
      if (counters.array_items > limits.total_array_items) throw new TypeError("Workflow source exceeds total array items bound");
      for (const item of nested) visit(item, depth + 1);
      return;
    }
    const entries = Object.entries(nested);
    if (entries.length > limits.max_record_properties) throw new TypeError("Workflow source exceeds record properties bound");
    counters.record_properties += entries.length;
    if (counters.record_properties > limits.total_record_properties) {
      throw new TypeError("Workflow source exceeds total record properties bound");
    }
    for (const [key, item] of entries) {
      if (forbiddenKeys.has(key)) throw new TypeError(`Workflow source rejects prototype key ${key}`);
      if (key.length > 256) throw new TypeError("Workflow source exceeds key length bound");
      visit(item, depth + 1);
    }
  };
  visit(value, 0);
}

export function parseWorkflowSourceJson(text: string): Record<string, unknown> {
  assertWorkflowSourceBytes(text);
  const parsed = parseJsonWithoutDuplicateKeys(text, "Workflow source");
  if (parsed === null || Array.isArray(parsed) || typeof parsed !== "object") {
    throw new TypeError("Workflow source must be a JSON object");
  }
  assertWorkflowJsonBounds(parsed);
  return parsed as Record<string, unknown>;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function sourceIdentity(path: string): string {
  const filename = path.split("/").at(-1)?.replace(/\.json$/u, "") ?? "";
  const id = filename.toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-|-$/gu, "");
  if (!/^[a-z]/u.test(id)) throw new TypeError(`Workflow source has unsafe identity: ${path}`);
  return id;
}

function displayName(path: string): string {
  return sourceIdentity(path).split("-").map((part) => part[0]?.toUpperCase() + part.slice(1)).join(" ");
}

function capabilityFromIdentity(identity: string): "image" | "video" | "speech" {
  if (/^(?:tts|audio)(?:-|$)/u.test(identity)) return "speech";
  if (/^(?:video|i2v)(?:-|$)/u.test(identity)) return "video";
  return "image";
}

function capabilityFromOutputs(
  identity: string,
  outputs: readonly WorkflowOutputBinding[],
): "image" | "video" | "speech" {
  const kinds = new Set(outputs.map(({ media_kind }) => media_kind));
  if (kinds.size !== 1) return capabilityFromIdentity(identity);
  switch (outputs[0]?.media_kind) {
    case "audio": return "speech";
    case "video": return "video";
    case "image": return "image";
    default: return capabilityFromIdentity(identity);
  }
}

function descriptor(input: {
  readonly capability: "image" | "video" | "speech";
  readonly digest: string;
  readonly path: string;
  readonly provider_id: "comfyui.local" | "runninghub";
  readonly supports_cancel: boolean;
  readonly parameter_schema: StrictJsonRecord;
}): WorkflowDescriptor {
  return {
    adapter: { id: input.provider_id === "runninghub" ? "runninghub" : "comfyui", version: "1.0.0" },
    capabilities: [input.capability],
    digest: input.digest,
    display_name: displayName(input.path),
    model_id: "workflow-runtime",
    parameter_schema: input.parameter_schema,
    provider_id: input.provider_id,
    supports_cancel: input.supports_cancel,
    version: "1.0.0",
    workflow_id: sourceIdentity(input.path),
  };
}

function nodeRecord(graph: Record<string, unknown>, nodeId: string): Record<string, unknown> {
  const node = graph[nodeId];
  if (node === null || Array.isArray(node) || typeof node !== "object") {
    throw new TypeError(`Workflow graph node ${nodeId} must be an object`);
  }
  return node as Record<string, unknown>;
}

function scalarDefault(value: unknown): string | number | boolean {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  throw new TypeError("Optional workflow markers require a non-connection scalar default");
}

function scalarSchema(value: string | number | boolean): StrictJsonRecord {
  if (typeof value === "string") return { type: "string" };
  if (typeof value === "number") return { type: "number" };
  return { type: "boolean" };
}

function title(node: Record<string, unknown>): string | undefined {
  const meta = node._meta;
  if (meta === null || Array.isArray(meta) || typeof meta !== "object") return undefined;
  return typeof (meta as Record<string, unknown>).title === "string"
    ? (meta as Record<string, unknown>).title as string
    : undefined;
}

function inputs(node: Record<string, unknown>, nodeId: string): Record<string, unknown> {
  const value = node.inputs;
  if (value === null || Array.isArray(value) || typeof value !== "object") {
    throw new TypeError(`Workflow graph node ${nodeId} is missing inputs`);
  }
  return value as Record<string, unknown>;
}

function compileComfyGraph(source: WorkflowSource): {
  readonly descriptor: WorkflowDescriptor;
  readonly graph: Record<string, unknown>;
  readonly inputs: readonly WorkflowInputBinding[];
  readonly outputs: readonly WorkflowOutputBinding[];
} {
  const graph = parseWorkflowSourceJson(source.text);
  const nodeIds = Object.keys(graph).sort();
  if (nodeIds.length > workflowJsonLimits.top_level_graph_nodes) throw new TypeError("Workflow source exceeds node count bound");
  const bindings: WorkflowInputBinding[] = [];
  const outputs: WorkflowOutputBinding[] = [];
  const properties: Record<string, StrictJsonValue> = {};
  const required: string[] = [];
  for (const nodeId of nodeIds) {
    const node = nodeRecord(graph, nodeId);
    const nodeInputs = inputs(node, nodeId);
    const nodeTitle = title(node);
    if (nodeTitle === undefined) continue;
    const tokens = nodeTitle.split(",").map((part) => part.trim()).filter(Boolean);
    const output = tokens.map((token) => outputPattern.exec(token)).find((match) => match !== null);
    const classType = node.class_type;
    if (typeof classType === "string" && outputClasses[classType] !== undefined) {
      outputs.push({ media_kind: outputClasses[classType]!, node_id: nodeId, output: output?.[1] ?? "output" });
    }
    for (const token of tokens) {
      if (outputPattern.test(token)) continue;
      const marker = markerPattern.exec(token);
      if (marker === null) {
        if (token.startsWith("$")) throw new TypeError(`Workflow marker ${token} is invalid`);
        continue;
      }
      const parameter = marker[2]!;
      const inputField = marker[4] ?? parameter;
      const upload = marker[1] === "~" || marker[3] === "~";
      const isRequired = marker[5] === "!";
      if (!(inputField in nodeInputs)) throw new TypeError(`Workflow marker ${token} does not name an exact inputs key`);
      if (properties[parameter] !== undefined) throw new TypeError(`Workflow parameter ${parameter} is duplicated`);
      const defaultValue = scalarDefault(nodeInputs[inputField]);
      const schema = upload ? { type: "string" } : scalarSchema(defaultValue);
      properties[parameter] = isRequired ? schema : { ...schema, default: defaultValue };
      if (isRequired) required.push(parameter);
      bindings.push({ input_field: inputField, node_id: nodeId, parameter, required: isRequired, source: upload ? "resource" : "parameter" });
    }
  }
  bindings.sort((left, right) => `${left.node_id}:${left.input_field}`.localeCompare(`${right.node_id}:${right.input_field}`, "en"));
  outputs.sort((left, right) => `${left.node_id}:${left.output}`.localeCompare(`${right.node_id}:${right.output}`, "en"));
  required.sort();
  const parameter_schema: StrictJsonRecord = {
    properties: Object.fromEntries(Object.entries(properties).sort(([left], [right]) => left.localeCompare(right, "en"))),
    ...(required.length === 0 ? {} : { required }),
    type: "object",
  };
  const identity = sourceIdentity(source.path);
  const digest = sha256(`onepix-comfyui-workflow-v1\0${canonicalProviderJson({ graph, inputs: bindings, outputs, parameter_schema })}`);
  return {
    descriptor: descriptor({
      capability: capabilityFromOutputs(identity, outputs),
      digest,
      parameter_schema,
      path: source.path,
      provider_id: "comfyui.local",
      supports_cancel: true,
    }),
    graph,
    inputs: bindings,
    outputs,
  };
}

export function compileComfyUiSource(source: WorkflowSource): ComfyUiCompileResult {
  const compiled = compileComfyGraph(source);
  if (compiled.outputs.length === 0) {
    return { availability: "unsupported-output", descriptor: compiled.descriptor };
  }
  const bundle: ComfyUiWorkflowBundle = {
    descriptor: compiled.descriptor,
    graph: compiled.graph,
    inputs: compiled.inputs,
    kind: "comfyui",
    outputs: compiled.outputs,
  };
  return { availability: "ready", bundle: comfyUiWorkflowBundleSchema.parse(bundle) as ComfyUiWorkflowBundle };
}

export function compileComfyUiBundle(source: WorkflowSource): ComfyUiWorkflowBundle {
  const result = compileComfyUiSource(source);
  if (result.availability !== "ready") throw new TypeError("ComfyUI workflow has unsupported-output availability");
  return result.bundle;
}

function parseRunningHubWorkflowSource(source: WorkflowSource): RunningHubWorkflowSource {
  const parsed = parseWorkflowSourceJson(source.text);
  if (
    Object.keys(parsed).length !== 2 ||
    parsed.source !== "runninghub" ||
    typeof parsed.workflow_id !== "string" ||
    !/^[1-9][0-9]{0,19}$/u.test(parsed.workflow_id)
  ) throw new TypeError("RunningHub workflow source must be exactly {source:\"runninghub\", workflow_id:<nonzero decimal string>}");
  return { source: "runninghub", workflow_id: parsed.workflow_id };
}

export function compileRunningHubSource(source: WorkflowSource): {
  readonly availability: "mapping-required";
  readonly descriptor: WorkflowDescriptor;
} & CompiledRunningHubWorkflowSource {
  const runningHubSource = parseRunningHubWorkflowSource(source);
  const source_sha256 = sha256(source.text);
  const workflow_id = sourceIdentity(source.path);
  return {
    availability: "mapping-required",
    descriptor: descriptor({
      capability: capabilityFromIdentity(workflow_id),
      digest: sha256(`onepix-runninghub-workflow-v1\0${canonicalProviderJson({ source_sha256, workflow_id })}`),
      parameter_schema: { properties: {}, type: "object" },
      path: source.path,
      provider_id: "runninghub",
      supports_cancel: false,
    }),
    kind: "runninghub-source",
    source: runningHubSource,
    source_sha256,
    workflow_id,
  };
}

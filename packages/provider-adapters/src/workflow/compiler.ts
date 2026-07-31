import { createHash } from "node:crypto";

import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";

import { canonicalProviderJson } from "../core/canonical-json.mjs";
import type { StrictJsonRecord, StrictJsonValue, WorkflowDescriptor } from "@onepix/model-ports";
import type {
  ComfyUiWorkflowBundle,
  RunningHubWorkflowBundle,
  WorkflowInputBinding,
  WorkflowOutputBinding,
} from "./contracts.js";

const MAX_DEPTH = 64;
const MAX_GRAPH_NODES = 256;
const MAX_SOURCE_BYTES = 4 * 1024 * 1024;
const MAX_STRING_LENGTH = 65_536;
const forbiddenKeys = new Set(["__proto__", "constructor", "prototype"]);
const markerPattern = /^\$(~)?([A-Za-z_][A-Za-z0-9_-]*)(?:\.([A-Za-z_][A-Za-z0-9_-]*))?(~)?(!)?(?::.*)?$/u;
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

export interface WorkflowSource {
  readonly path: string;
  readonly text: string;
}

export function parseJsonWithoutDuplicateKeys(text: string, label: string): unknown {
  try {
    return parseWithoutDuplicateKeys(text, false);
  } catch (error) {
    throw new TypeError(`${label} has duplicate or invalid JSON keys: ${String(error)}`);
  }
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function assertBoundedJson(value: unknown, depth = 0): void {
  if (depth > MAX_DEPTH) throw new TypeError("Workflow source exceeds nesting depth bound");
  if (typeof value === "string") {
    if (value.length > MAX_STRING_LENGTH) throw new TypeError("Workflow source exceeds string length bound");
    return;
  }
  if (value === null || typeof value === "boolean" || typeof value === "number") return;
  if (typeof value !== "object") throw new TypeError("Workflow source contains a non-JSON value");
  if (Array.isArray(value)) {
    for (const item of value) assertBoundedJson(item, depth + 1);
    return;
  }
  for (const [key, nested] of Object.entries(value)) {
    if (forbiddenKeys.has(key)) throw new TypeError(`Workflow source rejects prototype key ${key}`);
    if (key.length > 256) throw new TypeError("Workflow source exceeds key length bound");
    assertBoundedJson(nested, depth + 1);
  }
}

export function parseWorkflowSourceJson(text: string): Record<string, unknown> {
  if (Buffer.byteLength(text, "utf8") > MAX_SOURCE_BYTES) {
    throw new TypeError("Workflow source exceeds byte bound");
  }
  const parsed = parseJsonWithoutDuplicateKeys(text, "Workflow source");
  if (parsed === null || Array.isArray(parsed) || typeof parsed !== "object") {
    throw new TypeError("Workflow source must be a JSON object");
  }
  assertBoundedJson(parsed);
  return parsed as Record<string, unknown>;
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

function capability(path: string): "image" | "video" | "speech" {
  if (/(?:^|[-_])(?:tts|audio)(?:[-_]|$)/iu.test(path)) return "speech";
  if (/(?:^|[-_])(?:video|i2v|wan)(?:[-_]|$)/iu.test(path)) return "video";
  return "image";
}

function descriptor(input: {
  readonly digest: string;
  readonly path: string;
  readonly provider_id: "comfyui.local" | "runninghub";
  readonly supports_cancel: boolean;
  readonly parameter_schema: StrictJsonRecord;
}): WorkflowDescriptor {
  return {
    adapter: { id: input.provider_id === "runninghub" ? "runninghub" : "comfyui", version: "1.0.0" },
    capabilities: [capability(input.path)],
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
  if (typeof value === "boolean") return { type: "boolean" };
  throw new TypeError("Workflow scalar type is unsupported");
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

export function compileComfyUiBundle(source: WorkflowSource): ComfyUiWorkflowBundle {
  const graph = parseWorkflowSourceJson(source.text);
  const nodeIds = Object.keys(graph).sort();
  if (nodeIds.length > MAX_GRAPH_NODES) throw new TypeError("Workflow source exceeds node count bound");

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
      if (marker === null) continue;
      const parameter = marker[2]!;
      const inputField = marker[3] ?? parameter;
      const upload = marker[1] === "~" || marker[4] === "~";
      const isRequired = marker[5] === "!";
      if (!(inputField in nodeInputs)) {
        throw new TypeError(`Workflow marker ${token} does not name an exact inputs key`);
      }
      if (properties[parameter] !== undefined) throw new TypeError(`Workflow parameter ${parameter} is duplicated`);
      const defaultValue = scalarDefault(nodeInputs[inputField]);
      const schema = upload ? { type: "string" } : scalarSchema(defaultValue);
      properties[parameter] = isRequired ? schema : { ...schema, default: defaultValue };
      if (isRequired) required.push(parameter);
      bindings.push({
        input_field: inputField,
        node_id: nodeId,
        parameter,
        required: isRequired,
        source: upload ? "resource" : "parameter",
      });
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
  const digest = sha256(`onepix-comfyui-workflow-v1\0${canonicalProviderJson({ graph, inputs: bindings, outputs, parameter_schema })}`);
  return {
    descriptor: descriptor({ digest, parameter_schema, path: source.path, provider_id: "comfyui.local", supports_cancel: true }),
    graph,
    inputs: bindings,
    kind: "comfyui",
    outputs,
  };
}

export function compileRunningHubSource(source: WorkflowSource): RunningHubWorkflowBundle & { readonly availability: "mapping-required" } {
  parseWorkflowSourceJson(source.text);
  const remote_workflow_ref = sha256(source.text);
  return {
    availability: "mapping-required",
    descriptor: descriptor({
      digest: sha256(`onepix-runninghub-workflow-v1\0${remote_workflow_ref}`),
      parameter_schema: { properties: {}, type: "object" },
      path: source.path,
      provider_id: "runninghub",
      supports_cancel: false,
    }),
    inputs: [],
    kind: "runninghub",
    outputs: [],
    remote_workflow_ref,
  };
}

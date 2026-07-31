import { z } from "zod";

import {
  workflowCatalogEntrySchema,
  workflowDescriptorSchema,
  type WorkflowCatalogEntry,
  type WorkflowDescriptor,
} from "@onepix/model-ports";

const bindingIdentifierSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,127}$/u);

export interface WorkflowInputBinding {
  readonly input_field: string;
  readonly node_id: string;
  readonly parameter: string;
  readonly required: boolean;
  readonly source: "artifact" | "parameter" | "resource";
}

export const workflowInputBindingSchema = z.object({
  input_field: bindingIdentifierSchema,
  node_id: z.string().min(1).max(128),
  parameter: bindingIdentifierSchema,
  required: z.boolean(),
  source: z.enum(["artifact", "parameter", "resource"]),
}).strict();

export interface WorkflowOutputBinding {
  readonly media_kind: "image" | "video" | "audio";
  readonly node_id: string;
  readonly output: string;
}

export const workflowOutputBindingSchema = z.object({
  media_kind: z.enum(["image", "video", "audio"]),
  node_id: z.string().min(1).max(128),
  output: bindingIdentifierSchema,
}).strict();

export interface ComfyUiWorkflowBundle {
  readonly descriptor: WorkflowDescriptor;
  readonly graph: Record<string, unknown>;
  readonly inputs: readonly WorkflowInputBinding[];
  readonly kind: "comfyui";
  readonly outputs: readonly WorkflowOutputBinding[];
}

export interface RunningHubInputBinding {
  readonly parameter: string;
}

export interface RunningHubOutputBinding {
  readonly output: string;
}

export interface RunningHubWorkflowBundle {
  readonly descriptor: WorkflowDescriptor;
  readonly inputs: readonly RunningHubInputBinding[];
  readonly kind: "runninghub";
  readonly outputs: readonly RunningHubOutputBinding[];
  readonly remote_workflow_ref: string;
}

export type WorkflowBundle = ComfyUiWorkflowBundle | RunningHubWorkflowBundle;

const jsonRecordSchema = z.record(z.string(), z.unknown());

export const comfyUiWorkflowBundleSchema = z.object({
  descriptor: workflowDescriptorSchema,
  graph: jsonRecordSchema,
  inputs: z.array(workflowInputBindingSchema),
  kind: z.literal("comfyui"),
  outputs: z.array(workflowOutputBindingSchema).min(1),
}).strict();

export const runningHubWorkflowBundleSchema = z.object({
  descriptor: workflowDescriptorSchema,
  inputs: z.array(z.object({ parameter: bindingIdentifierSchema }).strict()),
  kind: z.literal("runninghub"),
  outputs: z.array(z.object({ output: bindingIdentifierSchema }).strict()),
  remote_workflow_ref: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict();

export const workflowBundleSchema = z.discriminatedUnion("kind", [
  comfyUiWorkflowBundleSchema,
  runningHubWorkflowBundleSchema,
]);

export interface WorkflowCatalog {
  readonly entries: readonly WorkflowCatalogEntry[];
  readonly schema_version: 1;
}

export const workflowCatalogSchema = z.object({
  entries: z.array(workflowCatalogEntrySchema),
  schema_version: z.literal(1),
}).strict();

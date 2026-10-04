import { z } from "zod";

import {
  type AdapterIdentity,
  type GenerationArtifactRef,
  type GenerationResourceRef,
  type GenerationTaskId,
  type ProviderSnapshotId,
  type ProviderProfileId,
  workflowCatalogEntrySchema,
  workflowDescriptorSchema,
  type WorkflowCatalogEntry,
  type WorkflowDescriptor,
} from "@onepix/model-ports";

export interface ResolvedWorkflowResource {
  readonly content_type: string;
  readonly filename: string;
  readonly size: number;
  readonly stream: AsyncIterable<Uint8Array>;
}

export interface WorkflowMaterializeRequest {
  readonly content_type: string;
  readonly kind: GenerationArtifactRef["kind"];
  readonly task_id: GenerationTaskId;
  readonly url: string;
}

export interface WorkflowResourceResolver {
  resolve(
    input: { readonly ref: GenerationResourceRef; readonly task_id: string },
    signal: AbortSignal,
  ): Promise<ResolvedWorkflowResource>;
}

export interface WorkflowResultMaterializer {
  materialize(
    input: WorkflowMaterializeRequest,
    signal: AbortSignal,
  ): Promise<GenerationArtifactRef>;
}

export interface WorkflowTaskBinding {
  readonly adapter: AdapterIdentity;
  readonly client_id?: string;
  readonly external_task_ref: string;
  readonly profile_id: ProviderProfileId;
  readonly snapshot_id: ProviderSnapshotId;
  readonly submitted_at: string;
  readonly task_id: GenerationTaskId;
  readonly workflow_digest: string;
}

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

export interface RunningHubWorkflowSource {
  readonly source: "runninghub";
  readonly workflow_id: string;
}

export const runningHubWorkflowSourceSchema = z.object({
  source: z.literal("runninghub"),
  workflow_id: z.string().regex(/^[1-9][0-9]{0,19}$/u),
}).strict();

export interface CompiledRunningHubWorkflowSource {
  readonly kind: "runninghub-source";
  readonly source: RunningHubWorkflowSource;
  readonly source_sha256: string;
  readonly workflow_id: string;
}

export const compiledRunningHubWorkflowSourceSchema = z.object({
  kind: z.literal("runninghub-source"),
  source: runningHubWorkflowSourceSchema,
  source_sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  workflow_id: z.string().regex(/^[a-z][a-z0-9-]{0,127}$/u),
}).strict();

export type WorkflowBundle = ComfyUiWorkflowBundle;

const jsonRecordSchema = z.record(z.string(), z.unknown());

export const comfyUiWorkflowBundleSchema = z.object({
  descriptor: workflowDescriptorSchema,
  graph: jsonRecordSchema,
  inputs: z.array(workflowInputBindingSchema),
  kind: z.literal("comfyui"),
  outputs: z.array(workflowOutputBindingSchema).min(1),
}).strict();

export const workflowBundleSchema = comfyUiWorkflowBundleSchema;

export type ComfyUiCompileResult =
  | { readonly availability: "ready"; readonly bundle: ComfyUiWorkflowBundle }
  | { readonly availability: "unsupported-output"; readonly descriptor: WorkflowDescriptor };

export interface WorkflowCatalog {
  readonly entries: readonly WorkflowCatalogEntry[];
  readonly schema_version: 1;
}

export const workflowCatalogSchema = z.object({
  entries: z.array(workflowCatalogEntrySchema),
  schema_version: z.literal(1),
}).strict();

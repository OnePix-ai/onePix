import { z } from "zod";
import { modelContextWindowTokensSchema, modelReasoningCapabilityV1Schema, type ModelReasoningCapabilityV1 } from "../generation/reasoning.js";

import {
  adapterIdentitySchema,
  strictJsonRecordSchema,
  type AdapterIdentity,
  type StrictJsonRecord,
} from "../generation/common.js";
import {
  managedToolNameSchema,
  type ManagedToolName,
} from "./managed-tool.js";

import { modelCapabilityObservationV1Schema, type ModelCapabilityObservationV1 } from "./capability-evidence.js";

export const providerIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u);
export const displayNameSchema = z.string().min(1).max(256);
export const modelIdSchema = z.string().min(1).max(128);
export const versionSchema = z.string().min(1).max(128);

export const providerCapabilitySchema = z.enum([
  "text",
  "vision",
  "image",
  "video",
  "speech",
  "transcription",
  "workflow",
]);
export type ProviderCapability = z.infer<typeof providerCapabilitySchema>;

export const manualProviderModelTypeSchema = z.enum(["text", "image", "video"]);
export type ManualProviderModelType = z.infer<typeof manualProviderModelTypeSchema>;

export const providerModelTypeAssignmentsSchema = z.array(z.object({
  model_id: modelIdSchema,
  type: manualProviderModelTypeSchema.nullable(),
}).strict()).min(1).max(10_000).refine(
  (assignments) => new Set(assignments.map(({ model_id }) => model_id)).size === assignments.length,
  "Model type assignments must be unique",
);
export type ProviderModelTypeAssignment = z.infer<typeof providerModelTypeAssignmentsSchema>[number];

export const modelModalitySchema = z.enum([
  "text",
  "image",
  "video",
  "audio",
  "json",
]);
export type ModelModality = z.infer<typeof modelModalitySchema>;

export const providerTransportKindSchema = z.enum([
  "https",
  "local-http",
  "websocket",
]);
export type ProviderTransportKind = z.infer<typeof providerTransportKindSchema>;

export interface ProviderDescriptor {
  readonly adapter: AdapterIdentity;
  readonly capabilities: readonly ProviderCapability[];
  readonly config_schema_version: 1;
  readonly display_name: string;
  readonly provider_id: string;
  readonly transport_kinds: readonly ProviderTransportKind[];
}

export const providerDescriptorSchema = z.object({
  adapter: adapterIdentitySchema,
  capabilities: z.array(providerCapabilitySchema),
  config_schema_version: z.literal(1),
  display_name: displayNameSchema,
  provider_id: providerIdSchema,
  transport_kinds: z.array(providerTransportKindSchema).min(1),
}).strict();

export interface ModelDescriptor {
  readonly vision_override?: boolean | undefined;
  readonly listed_image_input?: boolean | undefined;
  readonly context_window_tokens?: number | undefined;
  readonly reasoning_capability?: ModelReasoningCapabilityV1 | undefined;
  readonly catalog_status?: "pending" | "available" | undefined;
  readonly capability_observations?: readonly ModelCapabilityObservationV1[] | undefined;
  readonly adapter: AdapterIdentity;
  readonly capabilities: readonly ProviderCapability[];
  readonly input_modalities: readonly ModelModality[];
  readonly managed_tools?: ManagedToolName[] | undefined;
  readonly model_id: string;
  readonly output_modalities: readonly ModelModality[];
  readonly parameter_schema: StrictJsonRecord;
  readonly provider_id: string;
  readonly verified: boolean;
  readonly version: string;
}

/** Candidate selection is independent from evidence required by the execution path. */
export function isModelCapabilityCandidate(
  model: Pick<ModelDescriptor, "capabilities" | "catalog_status" | "verified">,
  capability: ProviderCapability,
): boolean {
  return model.catalog_status !== "pending" &&
    model.capabilities.includes(capability) &&
    (model.verified || capability === "text");
}

export const modelDescriptorSchema = z.object({
  vision_override: z.boolean().optional(),
  listed_image_input: z.boolean().optional(),
  context_window_tokens: modelContextWindowTokensSchema.optional(),
  reasoning_capability: modelReasoningCapabilityV1Schema.optional(),
  catalog_status: z.enum(["pending", "available"]).optional(),
  capability_observations: z.array(modelCapabilityObservationV1Schema).max(32).readonly().optional(),
  adapter: adapterIdentitySchema,
  capabilities: z.array(providerCapabilitySchema),
  input_modalities: z.array(modelModalitySchema),
  managed_tools: z.array(managedToolNameSchema).max(5).optional(),
  model_id: modelIdSchema,
  output_modalities: z.array(modelModalitySchema),
  parameter_schema: strictJsonRecordSchema,
  provider_id: providerIdSchema,
  verified: z.boolean(),
  version: versionSchema,
}).strict().superRefine((model, context) => {
  if ((model.vision_override !== undefined || model.listed_image_input !== undefined) &&
      (!model.capabilities.includes("text") || !model.output_modalities.includes("text") ||
       !["llm-text", "openai-compatible", "aliyun-token-plan", "volcengine-agent-plan"].includes(model.adapter.id))) {
    context.addIssue({ code: "custom", message: "Only chat models can configure picture input" });
  }
  const managedCatalog = model.adapter.id === model.provider_id &&
    (model.provider_id === "volcengine-agent-plan" || model.provider_id === "aliyun-token-plan");
  const unclassified = managedCatalog && model.catalog_status === "pending" && !model.verified &&
    model.capabilities.length === 0 && model.input_modalities.length === 0 && model.output_modalities.length === 0;
  if (!unclassified && (!model.capabilities.length || !model.input_modalities.length || !model.output_modalities.length)) context.addIssue({ code: "custom", message: "Only an unclassified managed catalog entry may omit capabilities and modalities" });
  if (model.capability_observations !== undefined && new Set(model.capability_observations.map(({ feature, execution_fingerprint }) => `${feature}:${execution_fingerprint}`)).size !== model.capability_observations.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Capability observations require unique execution combinations", path: ["capability_observations"] });
  }
  if (
    model.managed_tools !== undefined &&
    (new Set(model.managed_tools).size !== model.managed_tools.length ||
      !model.capabilities.includes("text"))
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Managed tools require one unique Text model binding",
      path: ["managed_tools"],
    });
  }
});

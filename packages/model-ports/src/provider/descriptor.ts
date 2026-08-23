import { z } from "zod";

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
  "realtime-speech",
  "workflow",
]);
export type ProviderCapability = z.infer<typeof providerCapabilitySchema>;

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
  capabilities: z.array(providerCapabilitySchema).min(1),
  config_schema_version: z.literal(1),
  display_name: displayNameSchema,
  provider_id: providerIdSchema,
  transport_kinds: z.array(providerTransportKindSchema).min(1),
}).strict();

export interface ModelDescriptor {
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

export const modelDescriptorSchema = z.object({
  adapter: adapterIdentitySchema,
  capabilities: z.array(providerCapabilitySchema).min(1),
  input_modalities: z.array(modelModalitySchema).min(1),
  managed_tools: z.array(managedToolNameSchema).max(5).optional(),
  model_id: modelIdSchema,
  output_modalities: z.array(modelModalitySchema).min(1),
  parameter_schema: strictJsonRecordSchema,
  provider_id: providerIdSchema,
  verified: z.boolean(),
  version: versionSchema,
}).strict().superRefine((model, context) => {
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
  if (
    model.capabilities.includes("realtime-speech") &&
    (!model.verified ||
      !model.input_modalities.includes("audio") ||
      !model.output_modalities.includes("audio"))
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Realtime speech requires one verified bidirectional audio binding",
      path: ["capabilities"],
    });
  }
});

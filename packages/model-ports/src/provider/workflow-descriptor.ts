import { z } from "zod";

import {
  adapterIdentitySchema,
  strictJsonRecordSchema,
  type AdapterIdentity,
  type StrictJsonRecord,
} from "../generation/common.js";
import {
  displayNameSchema,
  modelIdSchema,
  providerIdSchema,
  versionSchema,
} from "./descriptor.js";

export const workflowIdSchema = z.string()
  .regex(/^[a-z][a-z0-9-]{0,127}$/u);

const workflowCapabilitySchema = z.enum(["image", "video", "speech"]);

export interface WorkflowDescriptor {
  readonly adapter: AdapterIdentity;
  readonly capabilities: readonly ("image" | "video" | "speech")[];
  readonly digest: string;
  readonly display_name: string;
  readonly model_id: string;
  readonly parameter_schema: StrictJsonRecord;
  readonly provider_id: string;
  readonly supports_cancel: boolean;
  readonly version: string;
  readonly workflow_id: string;
}

export const workflowDescriptorSchema = z.object({
  adapter: adapterIdentitySchema,
  capabilities: z.array(workflowCapabilitySchema).min(1),
  digest: z.string().regex(/^[a-f0-9]{64}$/u),
  display_name: displayNameSchema,
  model_id: modelIdSchema,
  parameter_schema: strictJsonRecordSchema,
  provider_id: providerIdSchema,
  supports_cancel: z.boolean(),
  version: versionSchema,
  workflow_id: workflowIdSchema,
}).strict().superRefine((value, context) => {
  if (new Set(value.capabilities).size !== value.capabilities.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Workflow capabilities must be unique",
      path: ["capabilities"],
    });
  }
});

export const workflowAvailabilitySchema = z.enum([
  "mapping-required",
  "ready",
  "unsupported-output",
]);
export type WorkflowAvailability = z.infer<typeof workflowAvailabilitySchema>;

export interface WorkflowCatalogEntry {
  readonly availability: WorkflowAvailability;
  readonly descriptor: WorkflowDescriptor;
}

export const workflowCatalogEntrySchema = z.object({
  availability: workflowAvailabilitySchema,
  descriptor: workflowDescriptorSchema,
}).strict();

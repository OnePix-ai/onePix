import { z } from "zod";

import { providerProfileIdSchema,contractVersionSchema } from "./ids.js";

/** Optional telemetry from a provider. Unusable metadata must never invalidate its media or text. */
export const reportedModelIdSchema = z.string().min(1).max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:@/+~-]*$/u)
  .refine(id => !id.includes("://") && !/[\r\n]/u.test(id))
  .optional().catch(undefined);

export const capabilitySelectionSchema = z.object({
  model_id: z.string().min(1).max(128),
  profile_id: providerProfileIdSchema,
  provider_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
  workflow_id: z.string().min(1).max(256).optional().describe("Copy workflow_id only from the selected capability_catalog entry's workflow.workflow_id; omit workflow_id for direct API capabilities whose entry has no workflow; never derive workflow_id from model_id."),
}).strict();

export type CapabilitySelection = z.infer<typeof capabilitySelectionSchema>;

export const exactCapabilitySelectionSchema = capabilitySelectionSchema;
export type ExactCapabilitySelection = CapabilitySelection;

export const adapterIdentitySchema=z.object({id:z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),version:contractVersionSchema}).strict();
export type AdapterIdentity=z.infer<typeof adapterIdentitySchema>;

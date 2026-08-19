import { z } from "zod";

import { providerProfileIdSchema } from "@onepix/domain";

export const capabilitySelectionSchema = z.object({
  model_id: z.string().min(1).max(128),
  profile_id: providerProfileIdSchema,
  provider_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
  workflow_id: z.string().min(1).max(256).optional(),
}).strict();

export type CapabilitySelection = z.infer<typeof capabilitySelectionSchema>;

export const exactCapabilitySelectionSchema = capabilitySelectionSchema;
export type ExactCapabilitySelection = CapabilitySelection;

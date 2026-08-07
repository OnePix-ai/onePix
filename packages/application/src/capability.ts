import { z } from "zod";

export const capabilitySelectionSchema = z.object({
  model_id: z.string().min(1).max(128),
  provider_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
  workflow_id: z.string().min(1).max(256).optional(),
}).strict();

export type CapabilitySelection = z.infer<typeof capabilitySelectionSchema>;

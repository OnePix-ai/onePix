import { z } from "zod";
import { managedReferenceSchema } from "./managed-resources.js";
import { resourceProjectionStateSchema, resourceValidationStateSchema } from "./resources.js";

/** A presentation of verified host operations; content text cannot create these receipts. */
export const resourceActivitySchema = z.object({
  operation_id: z.string().min(1).max(128),
  command_id: z.string().min(1).max(128),
  name: z.string().min(1).max(256).optional(),
  action: z.enum(["create", "update", "clone", "trash", "restore", "validate", "set_enabled", "rebuild_projection", "copy", "edit", "archive", "adopt", "read", "apply"]),
  reference: managedReferenceSchema,
  previous: managedReferenceSchema.optional(),
  state: z.enum(["saved", "archived", "restored", "read", "applied"]),
  validation: resourceValidationStateSchema.optional(),
  projection: resourceProjectionStateSchema.optional(),
  enabled: z.boolean().optional(),
  applied: z.boolean(),
  replayed: z.boolean().optional(),
  structural_validation: z.enum(["passed", "failed"]).optional(),
  evaluation: z.literal("not_run").optional(),
  coverage: z.enum(["complete", "partial"]).optional(),
}).strict();
export type ResourceActivity = z.infer<typeof resourceActivitySchema>;
export const resourceActivityPayloadSchema = z.object({
  type: z.literal("resource.activity"),
  activities: z.array(resourceActivitySchema).min(1).max(32),
}).strict();

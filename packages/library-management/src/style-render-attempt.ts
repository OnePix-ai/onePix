import { z } from "zod";
import { isoDateTimeSchema, resourceRefSchema, resourceScopeSchema, sha256Schema, taskIdSchema } from "@onepix/domain";

const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/u);
/** Host-derived child authority. A model-written budget is never admission evidence. */
export const styleRenderBudgetSchema = z.object({
  schema_version: z.literal(1), id, task_id: taskIdSchema, scope: resourceScopeSchema,
  parent: z.object({ kind: z.enum(["representative", "creation", "pipeline-run"]), id, digest: sha256Schema }).strict(),
  policy_version: z.literal(1), created_at: isoDateTimeSchema,
  max_attempts: z.number().int().min(1).max(256),
  max_bytes: z.number().int().positive().max(2 ** 32),
  max_duration_ms: z.number().int().positive().max(3_600_000),
}).strict();
export const styleRenderAttemptAdmissionSchema = z.object({
  schema_version: z.literal(1), plane_id: id, binding_digest: sha256Schema,
  request: resourceRefSchema,
  request_id: z.string().regex(/^render_[a-z0-9]{26}$/u),
  correlation_id: z.string().regex(/^correlation_[a-z0-9]{26}$/u),
  max_bytes: z.number().int().positive().max(64 * 1024 * 1024),
  max_duration_ms: z.number().int().positive().max(120_000),
}).strict();
export const styleRenderAttemptSchema = styleRenderAttemptAdmissionSchema.extend({
  ordinal: z.number().int().min(1).max(256), terminal: resourceRefSchema.optional(),
}).strict();
export type StyleRenderBudget = z.infer<typeof styleRenderBudgetSchema>;
export type StyleRenderAttemptAdmission = z.infer<typeof styleRenderAttemptAdmissionSchema>;
export type StyleRenderAttempt = z.infer<typeof styleRenderAttemptSchema>;

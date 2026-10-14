import { z } from "zod";

import { pipelineReviewSchema } from "./pipeline.js";
import { onePixErrorRecordSchema } from "./errors.js";
import { contractVersionSchema, isoDateTimeSchema, taskIdSchema } from "./ids.js";

export const taskStatusSchema = z.enum([
  "pending",
  "running",
  "awaiting_review",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

export const providerInvocationScopeSchema = z.enum([
  "agent-interactive",
  "direct",
]);

export const taskMetadataSchema = z
  .object({
    completed_at: isoDateTimeSchema.nullable().optional(),
    config: z.record(z.string(), z.json()).optional(),
    created_at: isoDateTimeSchema,
    input: z.record(z.string(), z.json()),
    result: z.json().nullable().optional(),
    status: taskStatusSchema,
    task_id: taskIdSchema,
  })
  .strict();

export const taskRunOriginSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("standalone") }).strict(),
  z.object({ kind: z.literal("creation"), operation_id: z.string().min(1).max(128), task_session_id: z.string().min(1).max(128) }).strict(),
]);
export type TaskRunOriginV1 = z.infer<typeof taskRunOriginSchema>;

export const taskRunSchema = z
  .object({
    created_at: isoDateTimeSchema,
    error: onePixErrorRecordSchema.nullable().optional(),
    pipeline_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
    pipeline_version: contractVersionSchema,
    provider_invocation_scope: providerInvocationScopeSchema,
    origin: taskRunOriginSchema.optional(),
    review: pipelineReviewSchema.optional(),
    schema_version: z.literal(1),
    status: taskStatusSchema,
    task_id: taskIdSchema,
    updated_at: isoDateTimeSchema,
  })
  .strict().superRefine((run, context) => {
    if ((run.status === "awaiting_review") !== (run.review !== undefined)) {
      context.addIssue({ code: "custom", message: "Only a waiting run has an exact phase review" });
    }
  });

export type TaskStatus = z.infer<typeof taskStatusSchema>;
export type ProviderInvocationScope = z.infer<
  typeof providerInvocationScopeSchema
>;
export type TaskMetadata = z.infer<typeof taskMetadataSchema>;
export type TaskRunV1 = z.infer<typeof taskRunSchema>;

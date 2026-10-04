import { z } from "zod";

import { contractVersionSchema, taskIdSchema } from "./ids.js";
import { pipelineRequestSchema, pipelineStageSchema } from "./pipeline.js";

export const requestSha256Schema = z.string().regex(/^[a-f0-9]{64}$/u, {
  error: "RequestHasher must return a lowercase SHA-256 hex digest",
});

export const pipelineCheckpointSchema = z
  .object({
    completed_stage: pipelineStageSchema.nullable(),
    context: z.record(z.string(), z.json()),
    external_task_refs: z.record(z.string(), z.string()),
    next_stage: pipelineStageSchema.nullable(),
    pipeline_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
    pipeline_version: contractVersionSchema,
    request_sha256: requestSha256Schema,
    original_request: pipelineRequestSchema.optional(),
    schema_version: z.literal(1),
    task_id: taskIdSchema,
    updated_at: z.iso.datetime(),
  })
  .strict();

export type PipelineCheckpointV1 = z.infer<typeof pipelineCheckpointSchema>;

export function parseCheckpoint(value: unknown): PipelineCheckpointV1 {
  const checkpoint = pipelineCheckpointSchema.parse(value);
  return Object.freeze({
    ...checkpoint,
    context: Object.freeze({ ...checkpoint.context }),
    external_task_refs: Object.freeze({ ...checkpoint.external_task_refs }),
  });
}

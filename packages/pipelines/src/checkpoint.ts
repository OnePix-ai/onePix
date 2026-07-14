import type { JsonObject } from "@onepix/application";
import {
  contractVersionSchema,
  pipelineStageSchema,
  taskIdSchema,
  type ContractVersion,
  type PipelineStage,
  type TaskId,
} from "@onepix/domain";
import { z } from "zod";

export interface CheckpointStore {
  load(taskId: TaskId): Promise<PipelineCheckpointV1 | undefined>;
  save(checkpoint: PipelineCheckpointV1): Promise<void>;
  remove(taskId: TaskId): Promise<void>;
}

export interface PipelineCheckpointV1 {
  readonly completed_stage: PipelineStage | null;
  readonly context: JsonObject;
  readonly external_task_refs: Readonly<Record<string, string>>;
  readonly next_stage: PipelineStage | null;
  readonly pipeline_id: string;
  readonly pipeline_version: ContractVersion;
  readonly request_sha256: string;
  readonly schema_version: 1;
  readonly task_id: TaskId;
  readonly updated_at: string;
}

export const requestSha256Schema = z.string().regex(/^[a-f0-9]{64}$/u, {
  error: "RequestHasher must return a lowercase SHA-256 hex digest",
});

export const pipelineCheckpointSchema: z.ZodType<PipelineCheckpointV1> = z
  .object({
    completed_stage: pipelineStageSchema.nullable(),
    context: z.record(z.string(), z.json()),
    external_task_refs: z.record(z.string(), z.string()),
    next_stage: pipelineStageSchema.nullable(),
    pipeline_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
    pipeline_version: contractVersionSchema,
    request_sha256: requestSha256Schema,
    schema_version: z.literal(1),
    task_id: taskIdSchema,
    updated_at: z.iso.datetime(),
  })
  .strict();

export function parseCheckpoint(value: unknown): PipelineCheckpointV1 {
  const checkpoint = pipelineCheckpointSchema.parse(value);
  return Object.freeze({
    ...checkpoint,
    context: Object.freeze({ ...checkpoint.context }),
    external_task_refs: Object.freeze({ ...checkpoint.external_task_refs }),
  });
}

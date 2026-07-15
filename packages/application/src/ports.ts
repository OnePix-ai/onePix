import {
  contractVersionSchema,
  pipelineStageSchema,
  taskIdSchema,
  type ArtifactRecord,
  type ContractVersion,
  type OnePixErrorRecord,
  type PipelineEventV1,
  type PipelineRequestV1,
  type PipelineStage,
  type RelativeArtifactPath,
  type Storyboard,
  type StoryboardConfig,
  type TaskEventPayloadV1,
  type TaskEventRecordV1,
  type TaskId,
  type TaskMetadata,
  type TaskRunV1,
  type TaskStatus,
  type TraceEventV1,
} from "@onepix/domain";
import { z, type ZodType } from "zod";

export type JsonValue = boolean | JsonObject | JsonValue[] | null | number | string;

export type JsonObject = { readonly [key: string]: JsonValue };

export type PipelineServices = object;

export interface Clock {
  now(): Date;
}

export interface RequestHasher {
  hash(request: PipelineRequestV1): Promise<string>;
}

export interface Sleeper {
  sleep(delayMs: number, signal: AbortSignal): Promise<void>;
}

export interface PipelineEventSink {
  emit(event: PipelineEventV1): Promise<void>;
}

export interface TraceSink {
  emit(event: TraceEventV1): Promise<void>;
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

export interface CheckpointStore {
  load(taskId: TaskId): Promise<PipelineCheckpointV1 | undefined>;
  save(checkpoint: PipelineCheckpointV1): Promise<void>;
  remove(taskId: TaskId): Promise<void>;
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

export interface ArtifactPutRequest {
  readonly bytes: Uint8Array;
  readonly kind: string;
  readonly path: RelativeArtifactPath;
  readonly task_id: TaskId;
}

export interface ArtifactStore {
  put(input: ArtifactPutRequest): Promise<ArtifactRecord>;
  get(taskId: TaskId, path: RelativeArtifactPath): Promise<Uint8Array | undefined>;
  list(taskId: TaskId): Promise<readonly ArtifactRecord[]>;
}

export interface TaskIndexListQuery {
  readonly limit?: number;
  readonly offset?: number;
  readonly status?: TaskStatus;
}

export interface TaskIndex {
  put(value: TaskRunV1): Promise<void>;
  remove(taskId: TaskId): Promise<void>;
  list(query?: TaskIndexListQuery): Promise<readonly TaskRunV1[]>;
}

export interface ResourceResolution {
  /**
   * Informational resolved path. A consumer reopening it must use a guarded
   * boundary and reject bytes that do not match `sha256`.
   */
  readonly path: string;
  readonly relative_path: string;
  /** SHA-256 of the bytes verified during resolution, not a verified path handoff. */
  readonly sha256: string;
  readonly source: "user" | "legacy" | "packaged";
}

export interface ResourceResolver {
  resolve(relativePath: string): Promise<ResourceResolution | undefined>;
}

export interface TaskStore {
  loadMetadata(taskId: TaskId): Promise<TaskMetadata | undefined>;
  loadRun(taskId: TaskId): Promise<TaskRunV1 | undefined>;
  loadStoryboard(taskId: TaskId): Promise<Storyboard | undefined>;
  saveMetadata(taskId: TaskId, value: TaskMetadata): Promise<void>;
  saveRun(value: TaskRunV1): Promise<void>;
  saveStoryboard(taskId: TaskId, value: Storyboard): Promise<void>;
  saveConfigSnapshot(taskId: TaskId, value: StoryboardConfig): Promise<void>;
  markUnfinishedInterrupted(at: string): Promise<readonly TaskId[]>;
}

export interface EventJournalPort {
  append(taskId: TaskId, payload: TaskEventPayloadV1): Promise<TaskEventRecordV1>;
  read(taskId: TaskId): Promise<readonly TaskEventRecordV1[]>;
}

export interface PipelineRuntime {
  readonly taskId: TaskId;
  emitProgress(progress: number, detail?: string): Promise<void>;
}

export interface RetryPolicy {
  decide(error: OnePixErrorRecord, failedAttempt: number):
    | { retry: false }
    | { delay_ms: number; retry: true };
}

export interface PipelineStep<Context extends JsonObject, Services extends PipelineServices> {
  readonly id: PipelineStage;
  readonly version: ContractVersion;
  readonly retryPolicy: RetryPolicy;
  execute(context: Context, services: Services, signal: AbortSignal): Promise<Context>;
}

export interface PipelineDefinition<
  Input,
  Context extends JsonObject,
  Output extends JsonValue,
  Services extends PipelineServices,
> {
  readonly id: string;
  readonly version: ContractVersion;
  readonly inputSchema: ZodType<Input>;
  readonly contextSchema: ZodType<Context>;
  readonly outputSchema: ZodType<Output>;
  createContext(input: Input, runtime: PipelineRuntime): Promise<Context>;
  buildResult(context: Context): Promise<Output>;
  readonly steps: readonly PipelineStep<Context, Services>[];
}

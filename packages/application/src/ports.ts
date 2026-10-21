import {
  type ArtifactRecord,
  type ContractVersion,
  type OnePixErrorRecord,
  type PipelineCheckpointV1,
  type PipelineEventV1,
  type PipelineReviewV1,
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

export {
  parseCheckpoint,
  pipelineCheckpointSchema,
  requestSha256Schema,
} from "@onepix/domain";
export type { PipelineCheckpointV1 };

export type JsonValue = boolean | JsonObject | JsonValue[] | null | number | string;

export type JsonObject = { readonly [key: string]: JsonValue };

export interface ParseSchema<Output> {
  parse(value: unknown): Output;
}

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

export interface CheckpointStore {
  load(taskId: TaskId): Promise<PipelineCheckpointV1 | undefined>;
  save(checkpoint: PipelineCheckpointV1): Promise<void>;
  remove(taskId: TaskId): Promise<void>;
}

export interface ArtifactPutRequest {
  /** Trusted host callback, never serialized; revalidates authority at publication. */
  readonly admit?: () => Promise<void>;
  readonly bytes: Uint8Array;
  readonly kind: string;
  readonly path: RelativeArtifactPath;
  readonly task_id: TaskId;
}

export interface ArtifactStreamPutRequest extends Omit<ArtifactPutRequest,"bytes"|"admit"> {
 readonly size:number;readonly sha256:string;readonly chunks:AsyncIterable<Uint8Array>;admit():Promise<void>;
}
export interface ArtifactStore {
  /** Atomic read of already committed immutable bytes; safe inside a write admission callback. Never repairs or publishes. */
  readSnapshot?(taskId:TaskId,path:RelativeArtifactPath):Promise<{readonly record:ArtifactRecord;readonly bytes:Uint8Array}|undefined>;
  /** Native borrowed reader for an exact immutable artifact. The callback cannot retain its file capability. */
  withVerifiedSource?<T>(record:ArtifactRecord,consume:(source:import("./assets/contracts.js").ProductionMediaReaderV1)=>Promise<T>,signal?:AbortSignal):Promise<T>;
  put(input: ArtifactPutRequest): Promise<ArtifactRecord>;
  putStream?(input:ArtifactStreamPutRequest):Promise<ArtifactRecord>;
  get(taskId: TaskId, path: RelativeArtifactPath): Promise<Uint8Array | undefined>;
  /** Fresh exact-record and bounded byte read under the storage adapter's task guard. */
  getVerified?(record: ArtifactRecord): Promise<Uint8Array | undefined>;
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
  /** Bounded bytes read from the guarded file handle used to compute `sha256`. */
  readonly bytes: Uint8Array;
  readonly relative_path: string;
  /** SHA-256 of `bytes`; no filesystem authority crosses this boundary. */
  readonly sha256: string;
  readonly source: "user" | "legacy" | "packaged";
}

export interface ResourceResolver {
  resolve(relativePath: string): Promise<ResourceResolution | undefined>;
}

export interface TaskStore {
  listInterrupted(): Promise<readonly TaskId[]>;
  loadMetadata(taskId: TaskId): Promise<TaskMetadata | undefined>;
  loadRun(taskId: TaskId): Promise<TaskRunV1 | undefined>;
  loadStoryboard(taskId: TaskId): Promise<Storyboard | undefined>;
  saveMetadata(taskId: TaskId, value: TaskMetadata): Promise<void>;
  saveRun(value: TaskRunV1): Promise<void>;
  saveStoryboard(taskId: TaskId, value: Storyboard): Promise<void>;
  saveConfigSnapshot(taskId: TaskId, value: StoryboardConfig): Promise<void>;
  markUnfinishedInterrupted(at: string): Promise<readonly TaskId[]>;
}

export interface MediaRecoveryResult {
  readonly interrupted_task_ids: readonly TaskId[];
  readonly recovered_workspace_count: number;
  readonly removed_checkpoint_task_ids: readonly TaskId[];
  readonly schema_version: 1;
}

export interface MediaRecoveryService {
  recover(): Promise<MediaRecoveryResult>;
}

export interface EventJournalPort {
  append(taskId: TaskId, payload: TaskEventPayloadV1): Promise<TaskEventRecordV1>;
  read(taskId: TaskId): Promise<readonly TaskEventRecordV1[]>;
}

export interface PipelineRuntime {
  readonly taskId: TaskId;
  emitProgress(progress: number, detail?: string): Promise<void>;
}

export interface PipelineStepRuntime extends PipelineRuntime {
  externalTaskRef(key: string): string | undefined;
  registerExternalTaskRef(key: string, value: string): Promise<void>;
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
  execute(
    context: Context,
    services: Services,
    signal: AbortSignal,
    runtime: PipelineStepRuntime,
  ): Promise<Context>;
}

export interface PipelineDefinition<
  Input,
  Context extends JsonObject,
  Output extends JsonValue,
  Services extends PipelineServices,
> {
  readonly id: string;
  readonly version: ContractVersion;
  readonly inputSchema: ParseSchema<Input>;
  readonly contextSchema: ParseSchema<Context>;
  readonly outputSchema: ParseSchema<Output>;
  readonly projectCheckpointContext?: (
    context: JsonObject,
    sourceContext: JsonObject | undefined,
  ) => JsonObject;
  /** Called only after durable checkpoint publication, including before resume advances. */
  afterCheckpoint?(
    checkpoint: PipelineCheckpointV1,
    services: Services,
    signal: AbortSignal,
  ): Promise<PipelineReviewV1 | undefined>;
  createContext(input: Input, runtime: PipelineRuntime): Promise<Context>;
  buildResult(context: Context): Promise<Output>;
  readonly steps: readonly PipelineStep<Context, Services>[];
}

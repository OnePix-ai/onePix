import type {
  ContractVersion,
  OnePixErrorRecord,
  PipelineEventV1,
  PipelineRequestV1,
  PipelineStage,
  Storyboard,
  StoryboardConfig,
  TaskEventPayloadV1,
  TaskEventRecordV1,
  TaskId,
  TaskMetadata,
  TaskRunV1,
  TraceEventV1,
} from "@onepix/domain";
import type { ZodType } from "zod";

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

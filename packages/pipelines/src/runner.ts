import {
  sanitizeJsonValue,
  type Clock,
  type JsonObject,
  type JsonValue,
  type PipelineDefinition,
  type PipelineEventSink,
  type PipelineRuntime,
  type PipelineServices,
  type RequestHasher,
  type Sleeper,
  type TraceSink,
} from "@onepix/application";
import {
  onePixErrorRecordSchema,
  pipelineEventSchema,
  pipelineRequestSchema,
  pipelineStages,
  taskIdSchema,
  type OnePixErrorRecord,
  type PipelineEventV1,
  type PipelineRequestV1,
  type PipelineStage,
  type TaskId,
} from "@onepix/domain";
import { z } from "zod";

import {
  parseCheckpoint,
  requestSha256Schema,
  type CheckpointStore,
  type PipelineCheckpointV1,
} from "./checkpoint.js";
import {
  cancellationError,
  isCancellation,
  throwIfCancelled,
} from "./cancellation.js";
import { validatePipelineDefinition } from "./definition.js";
import { decideRetry } from "./retry.js";
import { isSinkDeliveryError, SinkDeliveryError, TraceWriter } from "./trace.js";

export interface PipelineRunnerDependencies {
  readonly checkpointStore: CheckpointStore;
  readonly clock: Clock;
  readonly pipelineEventSink: PipelineEventSink;
  readonly requestHasher: RequestHasher;
  readonly sleeper: Sleeper;
  readonly traceSink: TraceSink;
}

export interface PipelineRunRequest<
  Input,
  Context extends JsonObject,
  Output extends JsonValue,
  Services extends PipelineServices,
> {
  readonly definition: PipelineDefinition<Input, Context, Output, Services>;
  readonly input: unknown;
  readonly services: Services;
  readonly signal: AbortSignal;
  readonly taskId: TaskId;
}

export interface PipelineResumeRequest<
  Input,
  Context extends JsonObject,
  Output extends JsonValue,
  Services extends PipelineServices,
> {
  readonly definition: PipelineDefinition<Input, Context, Output, Services>;
  readonly input?: unknown;
  readonly services: Services;
  readonly signal: AbortSignal;
  readonly taskId: TaskId;
}

export interface PipelineRunResult<Output extends JsonValue> {
  readonly completed_stages: readonly PipelineStage[];
  readonly output: Output;
  readonly schema_version: 1;
  readonly status: "completed";
  readonly task_id: TaskId;
}

export const pipelineRunResultSchema = z
  .object({
    completed_stages: z.tuple([
      z.literal(pipelineStages[0]),
      z.literal(pipelineStages[1]),
      z.literal(pipelineStages[2]),
      z.literal(pipelineStages[3]),
      z.literal(pipelineStages[4]),
      z.literal(pipelineStages[5]),
      z.literal(pipelineStages[6]),
      z.literal(pipelineStages[7]),
    ]),
    output: z.json(),
    schema_version: z.literal(1),
    status: z.literal("completed"),
    task_id: taskIdSchema,
  })
  .strict();

type UnsequencedPipelineEvent = PipelineEventV1 extends infer Event
  ? Event extends unknown
    ? Omit<Event, "schema_version" | "sequence" | "timestamp">
    : never
  : never;

interface Failure {
  readonly record: OnePixErrorRecord;
  readonly rejection: unknown;
}

interface ExecutionState<
  Context extends JsonObject,
  Services extends PipelineServices,
> {
  readonly context: Context;
  readonly externalTaskRefs: Readonly<Record<string, string>>;
  readonly requestSha256: string;
  readonly runtimeState: RuntimeState;
  readonly services: Services;
  readonly startIndex: number;
}

interface RuntimeState {
  activeStage: PipelineStage | undefined;
  emitProgress:
    | ((progress: number, detail?: string) => Promise<void>)
    | undefined;
}

const storageSaveError: OnePixErrorRecord = Object.freeze({
  code: "STORAGE_FAILED",
  message: "Failed to save pipeline checkpoint",
  retryable: false,
});

const storageLoadError: OnePixErrorRecord = Object.freeze({
  code: "STORAGE_FAILED",
  message: "Failed to load pipeline checkpoint",
  retryable: false,
});

export class PipelineRunner {
  readonly #checkpointStore: CheckpointStore;
  readonly #clock: Clock;
  readonly #pipelineEventSink: PipelineEventSink;
  readonly #requestHasher: RequestHasher;
  readonly #sleeper: Sleeper;
  readonly #traceSink: TraceSink;

  constructor({
    checkpointStore,
    clock,
    pipelineEventSink,
    requestHasher,
    sleeper,
    traceSink,
  }: PipelineRunnerDependencies) {
    this.#checkpointStore = checkpointStore;
    this.#clock = clock;
    this.#pipelineEventSink = pipelineEventSink;
    this.#requestHasher = requestHasher;
    this.#sleeper = sleeper;
    this.#traceSink = traceSink;
  }

  async run<
    Input,
    Context extends JsonObject,
    Output extends JsonValue,
    Services extends PipelineServices,
  >({
    definition,
    input,
    services,
    signal,
    taskId,
  }: PipelineRunRequest<Input, Context, Output, Services>): Promise<PipelineRunResult<Output>> {
    const validatedDefinition = validatePipelineDefinition(definition);
    const parsedTaskId = taskIdSchema.parse(taskId);
    throwIfCancelled(signal);
    const request = parseRequest(validatedDefinition, input);
    const parsedInput = validatedDefinition.inputSchema.parse(request.input);
    const requestSha256 = await this.#hashRequest(request);
    throwIfCancelled(signal);
    const { runtime, runtimeState } = createRuntime(parsedTaskId);
    const context = validatedDefinition.contextSchema.parse(
      await validatedDefinition.createContext(parsedInput, runtime),
    );

    return this.#execute(
      validatedDefinition,
      parsedTaskId,
      signal,
      "pipeline.started",
      {
        context,
        externalTaskRefs: Object.freeze({}),
        requestSha256,
        runtimeState,
        services,
        startIndex: 0,
      },
    );
  }

  async resume<
    Input,
    Context extends JsonObject,
    Output extends JsonValue,
    Services extends PipelineServices,
  >({
    definition,
    input,
    services,
    signal,
    taskId,
  }: PipelineResumeRequest<Input, Context, Output, Services>): Promise<PipelineRunResult<Output>> {
    const validatedDefinition = validatePipelineDefinition(definition);
    const parsedTaskId = taskIdSchema.parse(taskId);
    throwIfCancelled(signal);

    let loaded: PipelineCheckpointV1 | undefined;
    try {
      loaded = await this.#checkpointStore.load(parsedTaskId);
    } catch {
      throw { ...storageLoadError };
    }
    if (loaded === undefined) {
      throw new Error("Pipeline checkpoint not found");
    }

    const saved = parseCheckpoint(loaded);
    validateCheckpointIdentity(saved, parsedTaskId, validatedDefinition.id, validatedDefinition.version);
    const startIndex = validateCheckpointStages(saved);

    if (input !== undefined) {
      const request = parseRequest(validatedDefinition, input);
      validatedDefinition.inputSchema.parse(request.input);
      const requestSha256 = await this.#hashRequest(request);
      if (requestSha256 !== saved.request_sha256) {
        throw new Error("Pipeline checkpoint request hash does not match resume input");
      }
    }

    const context = validatedDefinition.contextSchema.parse(saved.context);
    const { runtimeState } = createRuntime(parsedTaskId);
    throwIfCancelled(signal);
    return this.#execute(
      validatedDefinition,
      parsedTaskId,
      signal,
      "pipeline.resumed",
      {
        context,
        externalTaskRefs: Object.freeze({ ...saved.external_task_refs }),
        requestSha256: saved.request_sha256,
        runtimeState,
        services,
        startIndex,
      },
    );
  }

  async #execute<
    Input,
    Context extends JsonObject,
    Output extends JsonValue,
    Services extends PipelineServices,
  >(
    definition: PipelineDefinition<Input, Context, Output, Services>,
    taskId: TaskId,
    signal: AbortSignal,
    startEvent: "pipeline.resumed" | "pipeline.started",
    state: ExecutionState<Context, Services>,
  ): Promise<PipelineRunResult<Output>> {
    let eventSequence = 0;
    let eventQueue: Promise<void> = Promise.resolve();
    let context = state.context;
    const completedStages = [...pipelineStages.slice(0, state.startIndex)];
    const trace = new TraceWriter(this.#clock, this.#traceSink);

    const emit = (event: UnsequencedPipelineEvent): Promise<void> => {
      const delivery = eventQueue.then(async () => {
        const parsedEvent = pipelineEventSchema.parse(
          sanitizeJsonValue({
            ...event,
            schema_version: 1,
            sequence: eventSequence,
            timestamp: this.#clock.now().toISOString(),
          }),
        );
        try {
          await this.#pipelineEventSink.emit(parsedEvent);
        } catch {
          throw new SinkDeliveryError("Pipeline event");
        }
        eventSequence += 1;
      });
      eventQueue = delivery.catch(() => undefined);
      return delivery;
    };

    state.runtimeState.emitProgress = async (progress, detail) => {
        if (state.runtimeState.activeStage === undefined) {
          throw new Error("Pipeline progress requires an active stage");
        }
        await emit({
          ...(detail === undefined ? {} : { detail }),
          progress,
          stage: state.runtimeState.activeStage,
          type: "stage.progress",
        });
    };

    try {
      await emit({
        pipeline_id: definition.id,
        pipeline_version: definition.version,
        type: startEvent,
      });
      await trace.append(startEvent, {
        pipeline_id: definition.id,
        pipeline_version: definition.version,
        task_id: taskId,
      });
      throwIfCancelled(signal);

      for (let index = state.startIndex; index < definition.steps.length; index += 1) {
        const step = definition.steps[index];
        if (step === undefined) {
          throw new Error(`Pipeline step ${index} is missing`);
        }
        throwIfCancelled(signal);
        state.runtimeState.activeStage = step.id;
        await emit({ stage: step.id, type: "stage.started" });

        let attempt = 0;
        while (true) {
          attempt += 1;
          throwIfCancelled(signal);
          await trace.append("stage.attempt.started", {
            attempt,
            stage: step.id,
            task_id: taskId,
          });

          try {
            context = definition.contextSchema.parse(
              await step.execute(context, state.services, signal),
            );
            break;
          } catch (error) {
            if (isSinkDeliveryError(error)) {
              throw error;
            }
            const failure = normalizeFailure(error, signal);
            const decision = decideRetry(step.retryPolicy, failure.record, attempt);
            if (!decision.retry) {
              throw failure.rejection;
            }
            await trace.append("stage.retry.scheduled", {
              attempt,
              delay_ms: decision.delay_ms,
              error: { ...failure.record },
              stage: step.id,
              task_id: taskId,
            });
            try {
              await this.#sleeper.sleep(decision.delay_ms, signal);
            } catch (error) {
              if (isCancellation(error, signal)) {
                throw cancellationError();
              }
              throw error;
            }
            throwIfCancelled(signal);
          }
        }

        const nextStage = definition.steps[index + 1]?.id ?? null;
        const checkpoint = parseCheckpoint({
          completed_stage: step.id,
          context,
          external_task_refs: Object.freeze({ ...state.externalTaskRefs }),
          next_stage: nextStage,
          pipeline_id: definition.id,
          pipeline_version: definition.version,
          request_sha256: state.requestSha256,
          schema_version: 1,
          task_id: taskId,
          updated_at: this.#clock.now().toISOString(),
        });
        try {
          await this.#checkpointStore.save(checkpoint);
        } catch {
          throw { ...storageSaveError };
        }
        throwIfCancelled(signal);
        completedStages.push(step.id);
        await emit({ stage: step.id, type: "stage.completed" });
        await trace.append("stage.completed", { stage: step.id, task_id: taskId });
      }

      throwIfCancelled(signal);
      const output = definition.outputSchema.parse(await definition.buildResult(context));
      throwIfCancelled(signal);
      const result: PipelineRunResult<Output> = {
        completed_stages: completedStages,
        output,
        schema_version: 1,
        status: "completed",
        task_id: taskId,
      };
      pipelineRunResultSchema.parse(result);
      throwIfCancelled(signal);
      await trace.append("pipeline.completed", { task_id: taskId });
      await emit({ output: result.output, type: "pipeline.completed" });
      try {
        await this.#checkpointStore.remove(taskId);
      } catch {
        // Terminal state is already committed; stale checkpoint cleanup is best-effort.
      }
      return result;
    } catch (error) {
      if (isSinkDeliveryError(error)) {
        throw error;
      }
      const failure = normalizeFailure(error, signal);
      const type = failure.record.code === "TASK_CANCELLED" ? "pipeline.cancelled" : "pipeline.failed";
      await trace.append(type, { error: { ...failure.record }, task_id: taskId });
      await emit({ error: failure.record, type });
      throw failure.rejection;
    }
  }

  async #hashRequest(request: PipelineRequestV1): Promise<string> {
    return requestSha256Schema.parse(await this.#requestHasher.hash(request));
  }
}

function createRuntime(taskId: TaskId): {
  readonly runtime: PipelineRuntime;
  readonly runtimeState: RuntimeState;
} {
  const runtimeState: RuntimeState = {
    activeStage: undefined,
    emitProgress: undefined,
  };
  return {
    runtime: {
      emitProgress: async (progress, detail) => {
        if (runtimeState.emitProgress === undefined) {
          throw new Error("Pipeline progress requires an active stage");
        }
        await runtimeState.emitProgress(progress, detail);
      },
      taskId,
    },
    runtimeState,
  };
}

function parseRequest<
  Input,
  Context extends JsonObject,
  Output extends JsonValue,
  Services extends PipelineServices,
>(
  definition: PipelineDefinition<Input, Context, Output, Services>,
  input: unknown,
): PipelineRequestV1 {
  return pipelineRequestSchema.parse({
    input,
    pipeline_id: definition.id,
    pipeline_version: definition.version,
    schema_version: 1,
  });
}

function validateCheckpointIdentity(
  checkpoint: PipelineCheckpointV1,
  taskId: TaskId,
  pipelineId: string,
  pipelineVersion: string,
): void {
  if (checkpoint.task_id !== taskId) {
    throw new Error("Pipeline checkpoint task does not match resume task");
  }
  if (checkpoint.pipeline_id !== pipelineId) {
    throw new Error("Pipeline checkpoint pipeline does not match definition");
  }
  if (checkpoint.pipeline_version !== pipelineVersion) {
    throw new Error("Pipeline checkpoint version does not match definition");
  }
}

function validateCheckpointStages(checkpoint: PipelineCheckpointV1): number {
  const startIndex = checkpoint.next_stage === null
    ? pipelineStages.length
    : pipelineStages.indexOf(checkpoint.next_stage);
  const expectedCompleted = startIndex === 0 ? null : pipelineStages[startIndex - 1];
  if (checkpoint.completed_stage !== expectedCompleted) {
    throw new Error("Pipeline checkpoint stage transition is invalid");
  }
  return startIndex;
}

function normalizeFailure(error: unknown, signal: AbortSignal): Failure {
  if (isCancellation(error, signal)) {
    const record = cancellationError();
    return { record, rejection: record };
  }

  if (typeof error === "object" && error !== null) {
    const candidate = error as Partial<OnePixErrorRecord>;
    const parsed = onePixErrorRecordSchema.safeParse(
      sanitizeJsonValue({
        code: candidate.code ?? null,
        message: candidate.message ?? null,
        retryable: candidate.retryable ?? null,
      }),
    );
    if (parsed.success) {
      return { record: parsed.data, rejection: parsed.data };
    }
  }

  return {
    record: {
      code: "WORKFLOW_FAILED",
      message: "Pipeline execution failed",
      retryable: false,
    },
    rejection: error,
  };
}

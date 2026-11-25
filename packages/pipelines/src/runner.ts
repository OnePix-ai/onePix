import {
  PipelineStepPause,
  sanitizeJsonValue,
  pipelineTerminalCaptureSchema,
  type PipelineTerminalCapturePort,
  type Clock,
  type JsonObject,
  type JsonValue,
  type PipelineDefinition,
  type PipelineEventSink,
  type PipelineServices,
  type PipelineStepRuntime,
  type RequestHasher,
  type Sleeper,
  type TraceSink,
} from "@onepix/application";
import {
  creationCompositionPipelineStages,
  assetAnalysisPipelineStages,
  audioTranscriptionPipelineStages,
  digitalHumanPipelineStages,
  imageToVideoPipelineStages,
  onePixErrorRecordSchema,
  pipelineEventSchema,
  pipelineReviewSchema,
  type PipelineReviewV1,
  pipelineRequestSchema,
  pipelineStageSchema,
  pipelineStages,
  assetPreparationPipelineStages,shortDramaPipelineStages,seriesProductionPipelineStages,
  taskIdSchema,
  type OnePixErrorRecord,
  type PipelineEventV1,
  type PipelineRequestV1,
  type PipelineStage,
  type TaskId,
} from "@onepix/domain";
import { ProviderOperationError, providerFailureToTaskError } from "@onepix/model-ports";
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
  readonly terminalCapture?: PipelineTerminalCapturePort;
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

export interface PipelineCompletedResult<Output extends JsonValue> {
  readonly completed_stages: readonly PipelineStage[];
  readonly output: Output;
  readonly schema_version: 1;
  readonly status: "completed";
  readonly task_id: TaskId;
}

export interface PipelineReviewResult {
  readonly completed_stages: readonly PipelineStage[];
  readonly review: PipelineReviewV1;
  readonly schema_version: 1;
  readonly status: "awaiting_review";
  readonly task_id: TaskId;
}
export type PipelineRunResult<Output extends JsonValue> = PipelineCompletedResult<Output> | PipelineReviewResult;

const pipelineCompletedResultSchema = z
  .object({
    completed_stages: z.array(pipelineStageSchema).min(1)
      .superRefine((stages, context) => {
        const recognized = [
          pipelineStages,
          assetPreparationPipelineStages,shortDramaPipelineStages,seriesProductionPipelineStages,
          creationCompositionPipelineStages,
          assetAnalysisPipelineStages,
          digitalHumanPipelineStages,
          imageToVideoPipelineStages,
          audioTranscriptionPipelineStages,
        ].some(
          (expected) =>
            stages.length === expected.length &&
            new Set(stages).size === expected.length &&
            expected.every((stage) => stages.includes(stage)),
        );
        if (!recognized) {
          context.addIssue({
            code: "custom",
            message: "Completed stages must contain one exact pipeline lifecycle",
          });
        }
      }),
    output: z.json(),
    schema_version: z.literal(1),
    status: z.literal("completed"),
    task_id: taskIdSchema,
  })
  .strict();

export const pipelineRunResultSchema = z.discriminatedUnion("status", [
  pipelineCompletedResultSchema,
  z.object({ schema_version: z.literal(1), status: z.literal("awaiting_review"), task_id: taskIdSchema,
    completed_stages: z.array(pipelineStageSchema).min(1), review: pipelineReviewSchema }).strict(),
]);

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
  readonly checkpointSource: JsonObject | undefined;
  readonly resumeCheckpoint?: PipelineCheckpointV1;
  readonly externalTaskRefs: Record<string, string>;
  readonly requestSha256: string;
  readonly originalRequest: PipelineRequestV1 | undefined;
  readonly runtime: PipelineStepRuntime;
  readonly runtimeState: RuntimeState;
  readonly services: Services;
  readonly startIndex: number;
}

interface RuntimeState {
  activeStage: PipelineStage | undefined;
  emitProgress:
    | ((progress: number, detail?: string) => Promise<void>)
    | undefined;
  externalTaskRef: ((key: string) => string | undefined) | undefined;
  registerExternalTaskRef:
    | ((key: string, value: string) => Promise<void>)
    | undefined;
}

const externalTaskRefKeyPattern = /^[a-z][a-z0-9._/-]{0,127}$/u;
const externalTaskRefValuePattern = /^[A-Za-z0-9._:/-]{1,256}$/u;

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
  readonly #terminalCapture: PipelineTerminalCapturePort | undefined;
  readonly #clock: Clock;
  readonly #pipelineEventSink: PipelineEventSink;
  readonly #requestHasher: RequestHasher;
  readonly #sleeper: Sleeper;
  readonly #traceSink: TraceSink;

  constructor({
    terminalCapture,
    checkpointStore,
    clock,
    pipelineEventSink,
    requestHasher,
    sleeper,
    traceSink,
  }: PipelineRunnerDependencies) {
    this.#checkpointStore = checkpointStore;
    this.#terminalCapture = terminalCapture;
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
        checkpointSource: undefined,
        context,
        externalTaskRefs: {},
        requestSha256,
        originalRequest: request,
        runtime,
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
    const startIndex = validateCheckpointStages(
      saved,
      validatedDefinition.steps.map(({ id }) => id),
    );

    if (input !== undefined) {
      const request = parseRequest(validatedDefinition, input);
      validatedDefinition.inputSchema.parse(request.input);
      const requestSha256 = await this.#hashRequest(request);
      if (requestSha256 !== saved.request_sha256) {
        throw new Error("Pipeline checkpoint request hash does not match resume input");
      }
    }

    let originalRequest: PipelineRequestV1 | undefined = saved.original_request;
    if (this.#terminalCapture) {
      originalRequest = saved.original_request ?? parseRequest(validatedDefinition, input ?? saved.context.input);
      validatedDefinition.inputSchema.parse(originalRequest.input);
      if (await this.#hashRequest(originalRequest) !== saved.request_sha256) throw Error("Terminal capture cannot recover the original request");
    }
    const context = validatedDefinition.contextSchema.parse(saved.context);
    const { runtime, runtimeState } = createRuntime(parsedTaskId);
    throwIfCancelled(signal);
    return this.#execute(
      validatedDefinition,
      parsedTaskId,
      signal,
      "pipeline.resumed",
      {
        checkpointSource: saved.context,
        resumeCheckpoint: saved,
        context,
        externalTaskRefs: { ...saved.external_task_refs },
        requestSha256: saved.request_sha256,
        originalRequest,
        runtime,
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
    let checkpointQueue: Promise<void> = Promise.resolve();
    const checkpointFailures = new Set<unknown>();
    const externalTaskRefPublications = new Map<string, {
      durable: boolean;
      failure: unknown | undefined;
      publication: Promise<void> | undefined;
      value: string;
    }>();
    let context = state.context;
    let activeStageIndex: number | undefined;
    let lastAttemptProgress: number | undefined;
    let diagnosticStage: PipelineStage | undefined;
    let replayThrough: number | undefined;
    const definitionStages = definition.steps.map(({ id }) => id);
    const completedStages = [...definitionStages.slice(0, state.startIndex)];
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

    const createCheckpoint = (completedStage: PipelineStage | null, nextStage: PipelineStage | null) => {
      const checkpointContext = definition.projectCheckpointContext === undefined
        ? context
        : definition.projectCheckpointContext(context, state.checkpointSource);
      return parseCheckpoint({
        completed_stage: completedStage,
        context: checkpointContext,
        external_task_refs: { ...state.externalTaskRefs },
        next_stage: nextStage,
        pipeline_id: definition.id,
        pipeline_version: definition.version,
        request_sha256: state.requestSha256,
        ...(state.originalRequest ? { original_request: state.originalRequest } : {}),
        schema_version: 1,
        task_id: taskId,
        updated_at: this.#clock.now().toISOString(),
      });
    };

    const publishCheckpoint = (checkpoint: PipelineCheckpointV1): Promise<void> => {
      const publication = checkpointQueue.then(async () => {
        try {
          await this.#checkpointStore.save(checkpoint);
        } catch {
          throw { ...storageSaveError };
        }
      });
      checkpointQueue = publication.catch(() => undefined);
      void publication.catch((error: unknown) => {
        checkpointFailures.add(error);
      });
      return publication;
    };

    const reviewCheckpoint = async (checkpoint: PipelineCheckpointV1): Promise<PipelineReviewResult | undefined> => {
      if (!definition.afterCheckpoint) return undefined;
      if (!checkpoint.original_request) throw workflowFailure("Review checkpoint requires the original request");
      const response = await definition.afterCheckpoint(checkpoint, state.services, signal);
      throwIfCancelled(signal);
      if (response === undefined) return undefined;
      const review = pipelineReviewSchema.parse(response);
      if (review.request_digest !== state.requestSha256) throw workflowFailure("Review request identity does not match checkpoint");
      await trace.append("pipeline.awaiting_review", { phase_id: review.phase_id, task_id: taskId });
      await emit({ type: "pipeline.awaiting_review", review });
      return { schema_version: 1, status: "awaiting_review", task_id: taskId, completed_stages: [...completedStages], review };
    };

    const drainCheckpointQueue = async (): Promise<void> => {
      await checkpointQueue;
      const failure = checkpointFailures.values().next().value;
      if (failure !== undefined) {
        throw failure;
      }
    };

    const publishExternalTaskRef = (
      reference: {
        durable: boolean;
        failure: unknown | undefined;
        publication: Promise<void> | undefined;
        value: string;
      },
    ): Promise<void> => {
      const previousFailure = reference.failure;
      reference.durable = false;
      reference.failure = undefined;
      const publication = publishCheckpoint(
        createCheckpoint(
          activeStageIndex === 0 ? null : definition.steps[activeStageIndex! - 1]!.id,
          definition.steps[activeStageIndex!]!.id,
        ),
      );
      reference.publication = publication;
      void publication.then(
        () => {
          if (reference.publication === publication) {
            reference.durable = true;
            reference.publication = undefined;
            if (previousFailure !== undefined) {
              checkpointFailures.delete(previousFailure);
            }
          }
        },
        (error: unknown) => {
          if (reference.publication === publication) {
            reference.failure = error;
            reference.publication = undefined;
          }
        },
      );
      return publication;
    };

    state.runtimeState.emitProgress = (progress, detail) => {
      const stage = state.runtimeState.activeStage;
      if (stage === undefined) {
        return Promise.reject(new Error("Pipeline progress requires an active stage"));
      }
      if (!Number.isFinite(progress) || progress < 0 || progress > 1) {
        return Promise.reject(workflowFailure("Pipeline progress must be finite and between 0 and 1"));
      }
      if (lastAttemptProgress !== undefined && progress < lastAttemptProgress) {
        return Promise.reject(workflowFailure("Pipeline progress must be monotonic within a stage"));
      }
      const sanitizedDetail = detail === undefined ? undefined : sanitizeJsonValue(detail);
      if (sanitizedDetail !== undefined && typeof sanitizedDetail !== "string") {
        return Promise.reject(workflowFailure("Pipeline progress detail must be a string"));
      }
      lastAttemptProgress = progress;
      if (replayThrough !== undefined && progress <= replayThrough) return Promise.resolve();
      return emit({
        ...(sanitizedDetail === undefined ? {} : { detail: sanitizedDetail }),
        progress,
        stage,
        type: "stage.progress",
      });
    };

    state.runtimeState.externalTaskRef = (key) => {
      validateExternalTaskRefKey(key);
      return state.externalTaskRefs[key];
    };

    state.runtimeState.registerExternalTaskRef = (key, value) => {
      validateExternalTaskRefKey(key);
      validateExternalTaskRefValue(value);
      if (activeStageIndex === undefined) {
        return Promise.reject(new Error("Pipeline external references require an active stage"));
      }
      const existing = state.externalTaskRefs[key];
      if (existing !== undefined) {
        if (existing !== value) {
          return Promise.reject(workflowFailure("Pipeline external reference cannot be overwritten"));
        }
        let reference = externalTaskRefPublications.get(key);
        if (reference === undefined) {
          reference = { durable: true, failure: undefined, publication: undefined, value };
          externalTaskRefPublications.set(key, reference);
        }
        if (reference.publication !== undefined) {
          return reference.publication;
        }
        return reference.durable ? Promise.resolve() : publishExternalTaskRef(reference);
      }
      state.externalTaskRefs[key] = value;
      const reference = { durable: false, failure: undefined, publication: undefined, value };
      externalTaskRefPublications.set(key, reference);
      return publishExternalTaskRef(reference);
    };

    try {
      if (this.#terminalCapture && startEvent === "pipeline.started") await publishCheckpoint(createCheckpoint(null, definition.steps[0]!.id));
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

      if (state.resumeCheckpoint) {
        const review = await reviewCheckpoint(state.resumeCheckpoint);
        if (review) return review;
      }
      for (let index = state.startIndex; index < definition.steps.length; index += 1) {
        const step = definition.steps[index];
        if (step === undefined) {
          throw new Error(`Pipeline step ${index} is missing`);
        }
        throwIfCancelled(signal);
        lastAttemptProgress = undefined;
        replayThrough = undefined;
        diagnosticStage = step.id;
        await emit({ stage: step.id, type: "stage.started" });

        let attempt = 0;let continuations=0;
        while (true) {
          attempt += 1;
          throwIfCancelled(signal);
          let attemptSucceeded = false;
          let attemptError: unknown;
          state.runtimeState.activeStage = step.id;
          activeStageIndex = index;
          try {
            await trace.append("stage.attempt.started", {
              attempt,
              stage: step.id,
              task_id: taskId,
            });
            context = definition.contextSchema.parse(
              await step.execute(context, state.services, signal, state.runtime),
            );
            attemptSucceeded = true;
          } catch (error) {
            if(error instanceof PipelineStepPause){throwIfCancelled(signal);context=definition.contextSchema.parse(error.context);await drainCheckpointQueue();const checkpoint=createCheckpoint(index===0?null:definition.steps[index-1]!.id,step.id);await publishCheckpoint(checkpoint);const review=await reviewCheckpoint(checkpoint);if(review)return review;if(!definition.afterCheckpoint||++continuations>64)throw workflowFailure("Paused stage has no authenticated original review");continue;}
            attemptError = error;
          } finally {
            state.runtimeState.activeStage = undefined;
            activeStageIndex = undefined;
          }

          if (attemptSucceeded) {
            break;
          }
          if (isSinkDeliveryError(attemptError)) {
            throw attemptError;
          }
          const failure = normalizeFailure(attemptError, signal);
          const decision = decideRetry(step.retryPolicy, failure.record, attempt);
          if (!decision.retry) {
            throw failure.rejection;
          }
          await trace.append("stage.retry.scheduled", {
            attempt,
            delay_ms: decision.delay_ms,
            error: sanitizeJsonValue(failure.record),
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
          // A retried step can recount completed units from its original checkpoint.
          if (lastAttemptProgress !== undefined) replayThrough = Math.max(replayThrough ?? 0, lastAttemptProgress);
          lastAttemptProgress = undefined;
        }

        await drainCheckpointQueue();
        const nextStage = definition.steps[index + 1]?.id ?? null;
        const checkpoint = createCheckpoint(step.id, nextStage);
        await publishCheckpoint(checkpoint);
        throwIfCancelled(signal);
        completedStages.push(step.id);
        await emit({ stage: step.id, type: "stage.completed" });
        await trace.append("stage.completed", { stage: step.id, task_id: taskId });
        diagnosticStage = undefined;
        const review = await reviewCheckpoint(checkpoint);
        if (review) return review;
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
      if (this.#terminalCapture) {
        const checkpoint = await this.#checkpointStore.load(taskId);
        if (!checkpoint || !state.originalRequest) throw Error("Original terminal checkpoint is unavailable");
        await this.#terminalCapture.capture(pipelineTerminalCaptureSchema.parse({ schema_version: 1, request: state.originalRequest, request_digest: state.requestSha256, checkpoint, output: result.output }), signal);
        throwIfCancelled(signal);
      }
      await trace.append("pipeline.completed", { task_id: taskId });
      await emit({ output: result.output, type: "pipeline.completed" });
      await drainCheckpointQueue();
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
      const record = diagnosticStage && failure.record.diagnostic?.provider
        ? { ...failure.record, diagnostic: { ...failure.record.diagnostic, stage: diagnosticStage } }
        : failure.record;
      await trace.append(type, { error: sanitizeJsonValue(record), task_id: taskId });
      await emit({ error: record, type });
      throw failure.rejection;
    }
  }

  async #hashRequest(request: PipelineRequestV1): Promise<string> {
    return requestSha256Schema.parse(await this.#requestHasher.hash(request));
  }
}

function createRuntime(taskId: TaskId): {
  readonly runtime: PipelineStepRuntime;
  readonly runtimeState: RuntimeState;
} {
  const runtimeState: RuntimeState = {
    activeStage: undefined,
    emitProgress: undefined,
    externalTaskRef: undefined,
    registerExternalTaskRef: undefined,
  };
  return {
    runtime: {
      emitProgress: async (progress, detail) => {
        if (runtimeState.emitProgress === undefined) {
          throw new Error("Pipeline progress requires an active stage");
        }
        await runtimeState.emitProgress(progress, detail);
      },
      externalTaskRef: (key) => {
        if (runtimeState.externalTaskRef === undefined) {
          throw new Error("Pipeline external references require an active stage");
        }
        return runtimeState.externalTaskRef(key);
      },
      registerExternalTaskRef: async (key, value) => {
        if (runtimeState.registerExternalTaskRef === undefined) {
          throw new Error("Pipeline external references require an active stage");
        }
        await runtimeState.registerExternalTaskRef(key, value);
      },
      taskId,
    },
    runtimeState,
  };
}

function validateExternalTaskRefKey(key: string): void {
  if (!externalTaskRefKeyPattern.test(key)) {
    throw workflowFailure("Pipeline external reference key is invalid");
  }
}

function validateExternalTaskRefValue(value: string): void {
  if (!externalTaskRefValuePattern.test(value)) {
    throw workflowFailure("Pipeline external reference value is invalid");
  }
}

function workflowFailure(message: string): OnePixErrorRecord {
  return { code: "WORKFLOW_FAILED", message, retryable: false };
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

function validateCheckpointStages(
  checkpoint: PipelineCheckpointV1,
  stages: readonly PipelineStage[],
): number {
  const startIndex = checkpoint.next_stage === null
    ? stages.length
    : stages.indexOf(checkpoint.next_stage);
  const expectedCompleted = startIndex === 0 ? null : stages[startIndex - 1];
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
  if (error instanceof ProviderOperationError) {
    return { record: providerFailureToTaskError(error.failure), rejection: error };
  }

  if (typeof error === "object" && error !== null) {
    const candidate = error as Partial<OnePixErrorRecord>;
    const parsed = onePixErrorRecordSchema.safeParse(
      sanitizeJsonValue({
        code: candidate.code ?? null,
        message: candidate.message ?? null,
        retryable: candidate.retryable ?? null,
        ...(candidate.diagnostic === undefined ? {} : { diagnostic: candidate.diagnostic }),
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

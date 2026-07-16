import {
  utilityCommandSchema,
  utilityEventSchema,
  utilityStartupRequestId,
  type UtilityEvent,
} from "@onepix/contracts";
import type {
  JsonValue,
  PipelineExecutionObserver,
  PipelineExecutionOutcome,
  PipelineExecutionPort,
  TaskCoordinator,
  TaskEventPublisherPort,
} from "@onepix/application";
import {
  onePixErrorRecordSchema,
  type ContractVersion,
  type OnePixErrorRecord,
  type PipelineRequestV1,
  type TaskEventPayloadV1,
  type TaskEventRecordV1,
  type TaskId,
  type TaskRunV1,
} from "@onepix/domain";

export interface UtilityClock {
  now(): Date;
}

export interface UtilityPort {
  postMessage(message: UtilityEvent): void;
  onMessage(listener: (value: unknown) => void): () => void;
}

export interface UtilityRuntime {
  dispose(): void;
}

export interface UtilityRuntimeOptions {
  coordinator?: TaskCoordinator;
  onShutdown?(): void;
}

export interface UtilityPipelineRunnerRequest {
  readonly definition: unknown;
  readonly input?: unknown;
  readonly services: object;
  readonly signal: AbortSignal;
  readonly taskId: TaskId;
}

export interface UtilityPipelineRunnerResult {
  readonly output: JsonValue;
}

export interface UtilityPipelineRunnerPort {
  run(request: UtilityPipelineRunnerRequest): Promise<UtilityPipelineRunnerResult>;
  resume(request: UtilityPipelineRunnerRequest): Promise<UtilityPipelineRunnerResult>;
}

export interface UtilityPipelineExecutionDependencies {
  readonly clock: UtilityClock;
  readonly createRunner: (observer: PipelineExecutionObserver) => UtilityPipelineRunnerPort;
  readonly registry: {
    get(id: string, version: ContractVersion): unknown;
  };
  readonly services: object;
  readonly taskRuns: {
    loadRun(taskId: TaskId): Promise<TaskRunV1 | undefined>;
  };
}

const INVALID_REQUEST_ID = "invalid_command";
const taskFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Task execution failed",
  retryable: false,
});
const pipelineFailure = Object.freeze(onePixErrorRecordSchema.parse({
  code: "WORKFLOW_FAILED",
  message: "Pipeline execution failed",
  retryable: false,
}));
const pipelineNotFound = Object.freeze(onePixErrorRecordSchema.parse({
  code: "PIPELINE_NOT_FOUND",
  message: "Pipeline not found",
  retryable: false,
}));
const taskCancelled = Object.freeze(onePixErrorRecordSchema.parse({
  code: "TASK_CANCELLED",
  message: "Task cancelled",
  retryable: false,
}));

interface ExecutionObserverState {
  nextPipelineSequence: number;
  terminalSeen: boolean;
}

export class UtilityPipelineExecutionAdapter implements PipelineExecutionPort {
  readonly #active = new Map<TaskId, AbortController>();
  readonly #dependencies: UtilityPipelineExecutionDependencies;

  constructor(dependencies: UtilityPipelineExecutionDependencies) {
    this.#dependencies = dependencies;
  }

  async start(
    taskId: TaskId,
    request: PipelineRequestV1,
    observer: PipelineExecutionObserver,
  ): Promise<PipelineExecutionOutcome> {
    const definition = this.#dependencies.registry.get(
      request.pipeline_id,
      request.pipeline_version,
    );
    if (definition === undefined) {
      return this.#missingPipeline(observer);
    }
    return this.#execute(taskId, definition, request.input, observer, false);
  }

  async cancel(taskId: TaskId): Promise<void> {
    this.#active.get(taskId)?.abort();
  }

  async resume(
    taskId: TaskId,
    observer: PipelineExecutionObserver,
  ): Promise<PipelineExecutionOutcome> {
    let run: TaskRunV1 | undefined;
    try {
      run = await this.#dependencies.taskRuns.loadRun(taskId);
    } catch {
      return this.#failedBeforeRunner(observer, pipelineFailure);
    }
    if (run === undefined) {
      return this.#failedBeforeRunner(observer, pipelineFailure);
    }
    const definition = this.#dependencies.registry.get(
      run.pipeline_id,
      run.pipeline_version,
    );
    if (definition === undefined) {
      return this.#missingPipeline(observer);
    }
    return this.#execute(taskId, definition, undefined, observer, true);
  }

  async #execute(
    taskId: TaskId,
    definition: unknown,
    input: unknown,
    observer: PipelineExecutionObserver,
    resume: boolean,
  ): Promise<PipelineExecutionOutcome> {
    if (this.#active.has(taskId)) {
      return this.#failedBeforeRunner(observer, pipelineFailure);
    }
    const controller = new AbortController();
    this.#active.set(taskId, controller);
    const state: ExecutionObserverState = { nextPipelineSequence: 0, terminalSeen: false };
    const trackingObserver = trackExecutionObserver(observer, state);

    try {
      const runner = this.#dependencies.createRunner(trackingObserver);
      const request: UtilityPipelineRunnerRequest = {
        definition,
        ...(resume ? {} : { input }),
        services: this.#dependencies.services,
        signal: controller.signal,
        taskId,
      };
      const result = resume
        ? await runner.resume(request)
        : await runner.run(request);
      return Object.freeze({ output: result.output, status: "completed" });
    } catch (error) {
      const normalized = normalizePipelineFailure(error, controller.signal);
      if (!state.terminalSeen) {
        await trackingObserver.onEvent({
          event: {
            error: normalized,
            schema_version: 1,
            sequence: state.nextPipelineSequence,
            timestamp: this.#dependencies.clock.now().toISOString(),
            type: normalized.code === "TASK_CANCELLED"
              ? "pipeline.cancelled"
              : "pipeline.failed",
          },
          kind: "pipeline",
        });
      }
      return Object.freeze({
        error: normalized,
        status: normalized.code === "TASK_CANCELLED" ? "cancelled" : "failed",
      });
    } finally {
      if (this.#active.get(taskId) === controller) {
        this.#active.delete(taskId);
      }
    }
  }

  async #failedBeforeRunner(
    observer: PipelineExecutionObserver,
    error: OnePixErrorRecord,
  ): Promise<PipelineExecutionOutcome> {
    await observer.onEvent(failurePayload(error, this.#dependencies.clock));
    return Object.freeze({ error, status: "failed" });
  }

  async #missingPipeline(
    observer: PipelineExecutionObserver,
  ): Promise<PipelineExecutionOutcome> {
    return this.#failedBeforeRunner(observer, pipelineNotFound);
  }
}

function failurePayload(
  error: OnePixErrorRecord,
  clock: UtilityClock,
): TaskEventPayloadV1 {
  return {
    event: {
      error,
      schema_version: 1,
      sequence: 0,
      timestamp: clock.now().toISOString(),
      type: "pipeline.failed",
    },
    kind: "pipeline",
  };
}

function normalizePipelineFailure(error: unknown, signal: AbortSignal): OnePixErrorRecord {
  if (signal.aborted) {
    return taskCancelled;
  }
  try {
    const parsed = onePixErrorRecordSchema.safeParse(error);
    if (parsed.success) {
      return Object.freeze(parsed.data);
    }
  } catch {
    // Fixed generic failure below.
  }
  return pipelineFailure;
}

function trackExecutionObserver(
  observer: PipelineExecutionObserver,
  state: ExecutionObserverState,
): PipelineExecutionObserver {
  return {
    onEvent: async (payload) => {
      if (payload.kind === "pipeline") {
        state.nextPipelineSequence = Math.max(
          state.nextPipelineSequence,
          payload.event.sequence + 1,
        );
      }
      await observer.onEvent(payload);
      if (payload.kind === "pipeline") {
        state.terminalSeen = [
          "pipeline.cancelled",
          "pipeline.completed",
          "pipeline.failed",
        ].includes(payload.event.type);
      }
    },
  };
}

export function createUtilityTaskEventPublisher(
  port: UtilityPort,
  clock: UtilityClock,
): TaskEventPublisherPort {
  return Object.freeze({
    publish: async (record: TaskEventRecordV1): Promise<void> => {
      port.postMessage(utilityEventSchema.parse({
        event: record,
        request_id: `task_event_${record.task_id}_${record.journal_sequence}`,
        schema_version: 1,
        task_id: record.task_id,
        timestamp: clock.now().toISOString(),
        type: "task.event",
      }));
    },
  });
}

export function createUtilityRuntime(
  port: UtilityPort,
  clock: UtilityClock,
  options: UtilityRuntimeOptions = {},
): UtilityRuntime {
  const activeTasks = new Map<TaskId, Promise<void>>();
  let disposed = false;
  let initialized = options.coordinator === undefined;
  let listenerRemoved = false;
  let removeMessageListener: (() => void) | undefined;

  const post = (event: unknown): void => {
    port.postMessage(utilityEventSchema.parse(event));
  };

  const dispose = (): void => {
    const firstDispose = !disposed;
    disposed = true;
    if (removeMessageListener !== undefined && !listenerRemoved) {
      listenerRemoved = true;
      removeMessageListener();
    }
    if (firstDispose && options.coordinator !== undefined) {
      for (const taskId of activeTasks.keys()) {
        void options.coordinator.cancel(taskId).catch(() => undefined);
      }
    }
  };

  const postTaskFailure = (requestId: string, taskId: TaskId): void => {
    if (disposed) return;
    post({
      error: taskFailure,
      request_id: requestId,
      schema_version: 1,
      task_id: taskId,
      timestamp: clock.now().toISOString(),
      type: "task.failed",
    });
  };

  const runTaskOperation = (
    requestId: string,
    taskId: TaskId,
    operation: () => Promise<void>,
  ): void => {
    const running = Promise.resolve()
      .then(operation)
      .catch(() => postTaskFailure(requestId, taskId))
      .finally(() => {
        if (activeTasks.get(taskId) === running) {
          activeTasks.delete(taskId);
        }
      });
    activeTasks.set(taskId, running);
  };

  const registeredDisposer = port.onMessage((value) => {
    if (disposed) {
      return;
    }

    const result = utilityCommandSchema.safeParse(value);
    if (!result.success) {
      post({
        error: {
          code: "INVALID_COMMAND",
          message: "Malformed utility command",
        },
        request_id: requestIdFrom(value),
        schema_version: 1,
        timestamp: clock.now().toISOString(),
        type: "utility.error",
      });
      return;
    }

    switch (result.data.type) {
      case "health.check":
        if (!initialized) {
          return;
        }
        post({
          request_id: result.data.request_id,
          schema_version: 1,
          timestamp: clock.now().toISOString(),
          type: "health.pong",
        });
        return;
      case "utility.shutdown":
        dispose();
        options.onShutdown?.();
        return;
      case "task.cancel":
        if (!initialized || options.coordinator === undefined) return;
        {
          const command = result.data;
          const coordinator = options.coordinator;
          runTaskOperation(
            command.request_id,
            command.task_id,
            () => coordinator.cancel(command.task_id),
          );
        }
        return;
      case "task.resume":
        if (!initialized || options.coordinator === undefined) return;
        {
          const command = result.data;
          const coordinator = options.coordinator;
          runTaskOperation(
            command.request_id,
            command.task_id,
            () => coordinator.resume(command.task_id),
          );
        }
        return;
      case "task.start":
        if (!initialized || options.coordinator === undefined) return;
        {
          const command = result.data;
          const coordinator = options.coordinator;
          runTaskOperation(
            command.request_id,
            command.task_id,
            () => coordinator.start(command.task_id, command.input),
          );
        }
        return;
    }
  });
  removeMessageListener = registeredDisposer;

  if (disposed) {
    dispose();
  } else if (options.coordinator !== undefined) {
    const initialize = async (): Promise<void> => {
      try {
        const taskIds = await options.coordinator?.interruptAll() ?? [];
        if (disposed) return;
        for (const taskId of taskIds) {
          post({
            request_id: `utility_recovery_${taskId}`,
            schema_version: 1,
            task_id: taskId,
            timestamp: clock.now().toISOString(),
            type: "task.interrupted",
          });
        }
        post({
          request_id: utilityStartupRequestId,
          schema_version: 1,
          timestamp: clock.now().toISOString(),
          type: "health.ready",
        });
        initialized = true;
      } catch {
        if (!disposed) {
          try {
            post({
              error: {
                code: "UTILITY_INITIALIZATION_FAILED",
                message: "Utility initialization failed",
              },
              request_id: utilityStartupRequestId,
              schema_version: 1,
              timestamp: clock.now().toISOString(),
              type: "utility.error",
            });
          } catch {
            // Transport is unavailable; disposal still releases listener ownership.
          }
          dispose();
        }
      }
    };
    void initialize();
  } else {
    try {
      post({
        request_id: utilityStartupRequestId,
        schema_version: 1,
        timestamp: clock.now().toISOString(),
        type: "health.ready",
      });
    } catch (error) {
      try {
        dispose();
      } catch {
        // The readiness failure remains the primary setup error.
      }
      throw error;
    }
  }

  return { dispose };
}

function requestIdFrom(value: unknown): string {
  if (typeof value !== "object" || value === null || !("request_id" in value)) {
    return INVALID_REQUEST_ID;
  }
  const requestId = value.request_id;
  return typeof requestId === "string" && requestId.length > 0
    ? requestId
    : INVALID_REQUEST_ID;
}

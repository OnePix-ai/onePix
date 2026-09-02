import {
  onePixErrorRecordSchema,
  pipelineRequestSchema,
  providerInvocationScopeSchema,
  taskIdSchema,
  taskRunSchema,
  type OnePixErrorRecord,
  type PipelineRequestV1,
  type ProviderInvocationScope,
  type TaskEventPayloadV1,
  type TaskEventRecordV1,
  type TaskId,
  type TaskRunV1,
} from "@onepix/domain";

import type {
  Clock,
  EventJournalPort,
  JsonValue,
  TaskStore,
} from "./ports.js";
import type { TaskCompletionPort } from "./task-completion.js";

export type PipelineExecutionOutcome =
  | { readonly status: "completed"; readonly output: JsonValue }
  | { readonly status: "cancelled"; readonly error: OnePixErrorRecord }
  | { readonly status: "failed"; readonly error: OnePixErrorRecord };

export interface PipelineExecutionObserver {
  onEvent(payload: TaskEventPayloadV1): Promise<void>;
}

export interface TaskEventPublisherPort {
  publish(record: TaskEventRecordV1): Promise<void>;
}

export interface PipelineExecutionPort {
  start(
    taskId: TaskId,
    request: PipelineRequestV1,
    providerInvocationScope: ProviderInvocationScope,
    observer: PipelineExecutionObserver,
  ): Promise<PipelineExecutionOutcome>;
  cancel(taskId: TaskId): Promise<void>;
  resume(taskId: TaskId, observer: PipelineExecutionObserver): Promise<PipelineExecutionOutcome>;
}

export interface TaskCoordinator {
  start(
    taskId: TaskId,
    request: PipelineRequestV1,
    options?: { readonly provider_invocation_scope: ProviderInvocationScope },
  ): Promise<void>;
  cancel(taskId: TaskId): Promise<void>;
  resume(taskId: TaskId): Promise<void>;
  interruptAll(): Promise<readonly TaskId[]>;
}

export interface TaskStartOperation {
  readonly accepted: Promise<void>;
  readonly completion: Promise<void>;
}

export interface TaskCoordinatorDependencies {
  readonly clock: Clock;
  readonly completion?: TaskCompletionPort;
  readonly eventJournal: EventJournalPort;
  readonly execution: PipelineExecutionPort;
  readonly publisher: TaskEventPublisherPort;
  readonly taskStore: TaskStore;
}

const inputError = Object.freeze(onePixErrorRecordSchema.parse({
  code: "INPUT_INVALID",
  message: "Invalid task request",
  retryable: false,
}));

const executionError = Object.freeze(onePixErrorRecordSchema.parse({
  code: "WORKFLOW_FAILED",
  message: "Task execution failed",
  retryable: false,
}));

const cancellationError = Object.freeze(onePixErrorRecordSchema.parse({
  code: "TASK_CANCELLED",
  message: "Task cancelled",
  retryable: false,
}));

interface ObserverState {
  durableTerminal: "pipeline.cancelled" | "pipeline.completed" | "pipeline.failed" | undefined;
  durableTerminalError: OnePixErrorRecord | undefined;
  durableTerminalPersisted: boolean;
  nextPipelineSequence: number;
  pendingCompleted: TaskEventPayloadV1 | undefined;
  rejectedTerminalSequence: boolean;
}

interface ActiveExecution {
  readonly observer: PipelineExecutionObserver;
  readonly running: TaskRunV1;
  readonly state: ObserverState;
}

export class DefaultTaskCoordinator implements TaskCoordinator {
  readonly #active = new Set<TaskId>();
  readonly #activeExecutions = new Map<TaskId, ActiveExecution>();
  readonly #clock: Clock;
  readonly #completion: TaskCompletionPort | undefined;
  readonly #eventJournal: EventJournalPort;
  readonly #execution: PipelineExecutionPort;
  readonly #publisher: TaskEventPublisherPort;
  readonly #taskStore: TaskStore;

  constructor(dependencies: TaskCoordinatorDependencies) {
    this.#clock = dependencies.clock;
    this.#completion = dependencies.completion;
    this.#eventJournal = dependencies.eventJournal;
    this.#execution = dependencies.execution;
    this.#publisher = dependencies.publisher;
    this.#taskStore = dependencies.taskStore;
  }

  async start(
    taskId: TaskId,
    request: PipelineRequestV1,
    options?: { readonly provider_invocation_scope: ProviderInvocationScope },
  ): Promise<void> {
    await this.#start(taskId, request, options);
  }

  startWithAcceptance(
    taskId: TaskId,
    request: PipelineRequestV1,
    options?: { readonly provider_invocation_scope: ProviderInvocationScope },
  ): TaskStartOperation {
    const accepted = Promise.withResolvers<void>();
    const completion = this.#start(taskId, request, options, accepted.resolve);
    void completion.catch(accepted.reject);
    return Object.freeze({ accepted: accepted.promise, completion });
  }

  async #start(
    taskId: TaskId,
    request: PipelineRequestV1,
    options?: { readonly provider_invocation_scope: ProviderInvocationScope },
    onAccepted?: () => void,
  ): Promise<void> {
    const parsedTaskId = parseTaskId(taskId);
    const parsedRequest = parsePipelineRequest(request);
    const providerInvocationScope = parseProviderInvocationScope(
      options?.provider_invocation_scope ?? "direct",
    );
    if (this.#active.has(parsedTaskId)) {
      throw inputError;
    }
    this.#active.add(parsedTaskId);
    const timestamp = this.#clock.now().toISOString();
    const running = parseRun({
      created_at: timestamp,
      pipeline_id: parsedRequest.pipeline_id,
      pipeline_version: parsedRequest.pipeline_version,
      provider_invocation_scope: providerInvocationScope,
      schema_version: 1,
      status: "running",
      task_id: parsedTaskId,
      updated_at: timestamp,
    });

    try {
      await this.#taskStore.saveRun(running);
      onAccepted?.();
      await this.#executeAndPersist(
        running,
        (observer) => this.#execution.start(
          parsedTaskId,
          parsedRequest,
          providerInvocationScope,
          observer,
        ),
      );
    } finally {
      this.#active.delete(parsedTaskId);
    }
  }

  async cancel(taskId: TaskId): Promise<void> {
    const parsedTaskId = parseTaskId(taskId);
    void this.#execution.cancel(parsedTaskId).catch(() => undefined);
    const active = this.#activeExecutions.get(parsedTaskId);
    if (active !== undefined) {
      await this.#forceCancelled(active.running, active.observer, active.state);
      return;
    }
    const persisted = await this.#taskStore.loadRun(parsedTaskId);
    if (
      persisted === undefined ||
      (persisted.status !== "running" && persisted.status !== "interrupted")
    ) {
      return;
    }
    const state = await this.#observerStateFromJournal(parsedTaskId);
    await this.#forceCancelled(
      persisted,
      this.#createObserver(parsedTaskId, state),
      state,
    );
  }

  async resume(taskId: TaskId): Promise<void> {
    const parsedTaskId = parseTaskId(taskId);
    if (this.#active.has(parsedTaskId)) {
      throw inputError;
    }
    const previous = await this.#taskStore.loadRun(parsedTaskId);
    if (previous === undefined || (previous.status !== "failed" && previous.status !== "interrupted")) {
      throw inputError;
    }
    this.#active.add(parsedTaskId);
    const resumable = { ...previous };
    delete resumable.error;
    const running = parseRun({
      ...resumable,
      status: "running",
      updated_at: this.#clock.now().toISOString(),
    });

    try {
      await this.#taskStore.saveRun(running);
      await this.#executeAndPersist(
        running,
        (observer) => this.#execution.resume(parsedTaskId, observer),
      );
    } finally {
      this.#active.delete(parsedTaskId);
    }
  }

  async interruptAll(): Promise<readonly TaskId[]> {
    const active = [...this.#active].sort();
    for (const taskId of active) {
      try {
        await this.#execution.cancel(taskId);
      } catch {
        // Persisted interruption recovery still runs when an adapter is already gone.
      }
    }
    return Object.freeze([
      ...(await this.#taskStore.markUnfinishedInterrupted(this.#clock.now().toISOString())),
    ]);
  }

  async #executeAndPersist(
    running: TaskRunV1,
    execute: (observer: PipelineExecutionObserver) => Promise<PipelineExecutionOutcome>,
  ): Promise<void> {
    const state: ObserverState = {
      durableTerminal: undefined,
      durableTerminalError: undefined,
      durableTerminalPersisted: false,
      nextPipelineSequence: 0,
      pendingCompleted: undefined,
      rejectedTerminalSequence: false,
    };
    const observer = this.#createObserver(running.task_id, state);
    const activeExecution = Object.freeze({ observer, running, state });
    this.#activeExecutions.set(running.task_id, activeExecution);
    try {
      let outcome: PipelineExecutionOutcome;
      try {
        outcome = normalizeOutcome(await execute(observer));
      } catch {
        outcome = { error: executionError, status: "failed" };
        state.pendingCompleted = undefined;
      }

      if (state.durableTerminal !== undefined) {
        state.pendingCompleted = undefined;
        const durableStatus = state.durableTerminal === "pipeline.cancelled"
          ? "cancelled"
          : state.durableTerminal === "pipeline.failed"
            ? "failed"
            : "completed";
        const terminal = parseRun({
          ...running,
          ...(durableStatus === "completed" ? {} : {
            error: state.durableTerminalError ?? (
              durableStatus === "cancelled" ? cancellationError : executionError
            ),
          }),
          status: durableStatus,
          updated_at: this.#clock.now().toISOString(),
        });
        if (!state.durableTerminalPersisted) await this.#taskStore.saveRun(terminal);
        return;
      }

      if (state.pendingCompleted !== undefined && outcome.status !== "completed") {
        outcome = { error: executionError, status: "failed" };
        state.pendingCompleted = undefined;
      }

      if (state.rejectedTerminalSequence || (
        outcome.status === "completed" && state.pendingCompleted === undefined
      )) {
        outcome = { error: executionError, status: "failed" };
        state.pendingCompleted = undefined;
      }

      if (outcome.status === "completed") {
        try {
          await this.#completion?.complete(running.task_id);
        } catch {
          outcome = { error: executionError, status: "failed" };
          state.pendingCompleted = undefined;
        }
        if (outcome.status === "completed") {
          const completed = parseRun({
            ...running,
            status: "completed",
            updated_at: this.#clock.now().toISOString(),
          });
          await this.#taskStore.saveRun(completed);
          if (state.pendingCompleted !== undefined) {
            await this.#appendAndPublish(running.task_id, state.pendingCompleted, state);
          }
          return;
        }
      }

      const terminal = parseRun({
        ...running,
        error: outcome.error,
        status: outcome.status,
        updated_at: this.#clock.now().toISOString(),
      });
      await this.#taskStore.saveRun(terminal);
      if (state.durableTerminal === undefined) {
        await observer.onEvent({
          event: {
            error: outcome.error,
            schema_version: 1,
            sequence: state.nextPipelineSequence,
            timestamp: this.#clock.now().toISOString(),
            type: outcome.status === "cancelled" ? "pipeline.cancelled" : "pipeline.failed",
          },
          kind: "pipeline",
        });
      }
    } finally {
      if (this.#activeExecutions.get(running.task_id) === activeExecution) {
        this.#activeExecutions.delete(running.task_id);
      }
    }
  }

  #createObserver(taskId: TaskId, state: ObserverState): PipelineExecutionObserver {
    return {
      onEvent: async (payload) => {
        if (state.durableTerminal !== undefined) return;
        if (payload.kind === "pipeline") {
          state.nextPipelineSequence = Math.max(
            state.nextPipelineSequence,
            payload.event.sequence + 1,
          );
          if (payload.event.type === "pipeline.completed") {
            if (state.pendingCompleted !== undefined || state.durableTerminal !== undefined) {
              state.rejectedTerminalSequence = true;
              throw executionError;
            }
            state.pendingCompleted = payload;
            return;
          }
          if (
            ["pipeline.cancelled", "pipeline.failed"].includes(payload.event.type) &&
            (state.pendingCompleted !== undefined || state.durableTerminal !== undefined)
          ) {
            state.rejectedTerminalSequence = true;
            throw executionError;
          }
        }
        await this.#appendAndPublish(taskId, payload, state);
      },
    };
  }

  async #forceCancelled(
    running: TaskRunV1,
    observer: PipelineExecutionObserver,
    state: ObserverState,
  ): Promise<void> {
    if (state.durableTerminal !== undefined) return;
    state.pendingCompleted = undefined;
    state.rejectedTerminalSequence = false;
    let deliveryFailure: unknown;
    try {
      await observer.onEvent({
        event: {
          error: cancellationError,
          schema_version: 1,
          sequence: state.nextPipelineSequence,
          timestamp: this.#clock.now().toISOString(),
          type: "pipeline.cancelled",
        },
        kind: "pipeline",
      });
    } catch (error) {
      deliveryFailure = error;
    }
    if (
      state.durableTerminal === "pipeline.cancelled" &&
      !state.durableTerminalPersisted
    ) {
      await this.#taskStore.saveRun(parseRun({
        ...running,
        error: cancellationError,
        status: "cancelled",
        updated_at: this.#clock.now().toISOString(),
      }));
    }
    if (deliveryFailure !== undefined) throw deliveryFailure;
  }

  async #observerStateFromJournal(taskId: TaskId): Promise<ObserverState> {
    const records = await this.#eventJournal.read(taskId);
    const nextPipelineSequence = records.reduce((next, record) =>
      record.kind === "pipeline"
        ? Math.max(next, record.event.sequence + 1)
        : next, 0);
    return {
      durableTerminal: undefined,
      durableTerminalError: undefined,
      durableTerminalPersisted: false,
      nextPipelineSequence,
      pendingCompleted: undefined,
      rejectedTerminalSequence: false,
    };
  }

  async #appendAndPublish(
    taskId: TaskId,
    payload: TaskEventPayloadV1,
    state: ObserverState,
  ): Promise<void> {
    const record = await this.#eventJournal.append(taskId, payload);
    if (
      payload.kind === "pipeline" &&
      ["pipeline.cancelled", "pipeline.completed", "pipeline.failed"].includes(payload.event.type)
    ) {
      state.durableTerminal = payload.event.type as ObserverState["durableTerminal"];
      switch (payload.event.type) {
        case "pipeline.cancelled":
        case "pipeline.failed":
          state.durableTerminalError = payload.event.error;
          await this.#persistObservedTerminal(taskId, payload.event, state);
          break;
        case "pipeline.completed":
          state.durableTerminalError = undefined;
          state.durableTerminalPersisted = true;
          break;
      }
    }
    await this.#publisher.publish(record);
  }

  async #persistObservedTerminal(
    taskId: TaskId,
    event: Extract<
      TaskEventPayloadV1,
      { readonly kind: "pipeline" }
    >["event"] & {
      readonly type: "pipeline.cancelled" | "pipeline.failed";
    },
    state: ObserverState,
  ): Promise<void> {
    const current = await this.#taskStore.loadRun(taskId);
    if (current === undefined) throw executionError;
    const status = event.type === "pipeline.cancelled" ? "cancelled" : "failed";
    if (
      current.status !== status ||
      current.error?.code !== event.error.code ||
      current.error.message !== event.error.message ||
      current.error.retryable !== event.error.retryable
    ) {
      await this.#taskStore.saveRun(parseRun({
        ...current,
        error: event.error,
        status,
        updated_at: this.#clock.now().toISOString(),
      }));
    }
    state.durableTerminalPersisted = true;
  }
}

function normalizeOutcome(value: PipelineExecutionOutcome): PipelineExecutionOutcome {
  if (value.status === "completed") {
    return value;
  }
  const parsedError = onePixErrorRecordSchema.safeParse(value.error);
  if (!parsedError.success || (value.status !== "cancelled" && value.status !== "failed")) {
    throw executionError;
  }
  return Object.freeze({ error: Object.freeze(parsedError.data), status: value.status });
}

function parsePipelineRequest(value: unknown): PipelineRequestV1 {
  try {
    const result = pipelineRequestSchema.safeParse(value);
    if (result.success) return result.data;
  } catch {
    // Candidate values and parser details stay behind the Application boundary.
  }
  throw inputError;
}

function parseRun(value: unknown): TaskRunV1 {
  try {
    const result = taskRunSchema.safeParse(value);
    if (result.success) return Object.freeze(result.data);
  } catch {
    // Fixed generic failure below.
  }
  throw executionError;
}

function parseTaskId(value: unknown): TaskId {
  try {
    const result = taskIdSchema.safeParse(value);
    if (result.success) return result.data;
  } catch {
    // Fixed generic failure below.
  }
  throw inputError;
}

function parseProviderInvocationScope(value: unknown): ProviderInvocationScope {
  try {
    const result = providerInvocationScopeSchema.safeParse(value);
    if (result.success) return result.data;
  } catch {
    // Fixed generic failure below.
  }
  throw inputError;
}

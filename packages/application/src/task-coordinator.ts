import { canonicalCreationValue } from "./creation/contracts.js";
import {
  onePixErrorRecordSchema,
  pipelineRequestSchema,
  pipelineReviewSchema,
  type PipelineReviewV1,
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
  type TaskRunOriginV1,
} from "@onepix/domain";

import type {
  Clock,
  EventJournalPort,
  JsonValue,
  TaskStore,
} from "./ports.js";
import type { TaskCompletionPort } from "./task-completion.js";

export type PipelineExecutionOutcome =
  | { readonly status: "awaiting_review"; readonly review: PipelineReviewV1 }
  | { readonly status: "completed"; readonly output: JsonValue }
  | { readonly status: "interrupted"; readonly error: OnePixErrorRecord }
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
  /** Stop this original execution and join its worker without claiming a terminal. */
  interrupt(taskId: TaskId): Promise<void>;
  resume(taskId: TaskId, observer: PipelineExecutionObserver, originalRequest?: PipelineRequestV1): Promise<PipelineExecutionOutcome>;
}

export interface TaskCoordinator {
  start(
    taskId: TaskId,
    request: PipelineRequestV1,
    options?: { readonly provider_invocation_scope: ProviderInvocationScope; readonly origin?: TaskRunOriginV1 },
  ): Promise<void>;
  cancel(taskId: TaskId): Promise<void>;
  interrupt(taskId: TaskId): Promise<void>;
  resume(taskId: TaskId): Promise<void>;
  interruptAll(): Promise<readonly TaskId[]>;
}

export interface TaskStartOperation {
  readonly accepted: Promise<void>;
  readonly completion: Promise<void>;
}

export interface TaskInitializationPort {
  /** Resolve and initialize from the durable original owner. Resume must recover the original request. */
  prepare(input: { readonly run: TaskRunV1; readonly request?: PipelineRequestV1 }): Promise<PipelineRequestV1 | undefined>;
}
export interface TaskCoordinatorDependencies {
  readonly initialization?: TaskInitializationPort;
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
const interruptionError = Object.freeze(onePixErrorRecordSchema.parse({
  code: "TASK_INTERRUPTED", message: "Task execution interrupted", retryable: true,
}));

interface ObserverState {
  durableReview?: PipelineReviewV1;
  pendingReviewRecord?: TaskEventRecordV1;
  claimedTerminal: "cancelled" | "completed" | "failed" | undefined;
  durableTerminal: "pipeline.cancelled" | "pipeline.completed" | "pipeline.failed" | undefined;
  durableTerminalError: OnePixErrorRecord | undefined;
  persistedTerminal: "cancelled" | "completed" | "failed" | undefined;
  terminalClaimSettled: Promise<void> | undefined;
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
  #runWrites: Promise<unknown> = Promise.resolve();
  readonly #halted = new Map<TaskId, OnePixErrorRecord>();
  readonly #initialization: TaskInitializationPort | undefined;
  readonly #active = new Set<TaskId>();
  readonly #activeExecutions = new Map<TaskId, ActiveExecution>();
  readonly #clock: Clock;
  readonly #completion: TaskCompletionPort | undefined;
  readonly #eventJournal: EventJournalPort;
  readonly #execution: PipelineExecutionPort;
  readonly #publisher: TaskEventPublisherPort;
  readonly #taskStore: TaskStore;

  constructor(dependencies: TaskCoordinatorDependencies) {
    this.#initialization = dependencies.initialization;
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
    options?: { readonly provider_invocation_scope: ProviderInvocationScope; readonly origin?: TaskRunOriginV1 },
  ): Promise<void> {
    await this.#start(taskId, request, options);
  }

  startWithAcceptance(
    taskId: TaskId,
    request: PipelineRequestV1,
    options?: { readonly provider_invocation_scope: ProviderInvocationScope; readonly origin?: TaskRunOriginV1 },
  ): TaskStartOperation {
    const accepted = Promise.withResolvers<void>();
    const completion = this.#start(taskId, request, options, accepted.resolve);
    void completion.catch(accepted.reject);
    return Object.freeze({ accepted: accepted.promise, completion });
  }

  async #start(
    taskId: TaskId,
    request: PipelineRequestV1,
    options?: { readonly provider_invocation_scope: ProviderInvocationScope; readonly origin?: TaskRunOriginV1 },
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
      origin: options?.origin ?? { kind: "standalone" },
      schema_version: 1,
      status: "running",
      task_id: parsedTaskId,
      updated_at: timestamp,
    });

    let dispatched = false;
    try {
      await this.#saveRun(running);
      const initialized = await this.#initialization?.prepare({ run: running, request: parsedRequest });
      if (initialized && canonicalCreationValue(parsePipelineRequest(initialized)) !== canonicalCreationValue(parsedRequest)) throw inputError;
      const halted = this.#halted.get(parsedTaskId);
      if (halted) throw halted;
      if ((await this.#taskStore.loadRun(parsedTaskId))?.status !== "running") throw cancellationError;
      const stopped = this.#halted.get(parsedTaskId);
      if (stopped) throw stopped;
      onAccepted?.();
      dispatched = true;
      await this.#executeAndPersist(
        running,
        (observer) => this.#execution.start(
          parsedTaskId,
          parsedRequest,
          providerInvocationScope,
          observer,
        ),
      );
    } catch (error) {
      if (!dispatched) await this.#preserveUndispatched(running);
      throw error;
    } finally {
      this.#active.delete(parsedTaskId);
      this.#halted.delete(parsedTaskId);
    }
  }

  async cancel(taskId: TaskId): Promise<void> {
    const parsedTaskId = parseTaskId(taskId);
    if (this.#active.has(parsedTaskId)) this.#halted.set(parsedTaskId, cancellationError);
    await this.#execution.cancel(parsedTaskId).catch(() => undefined);
    const active = this.#activeExecutions.get(parsedTaskId);
    if (active !== undefined) {
      await this.#forceCancelled(active.running, active.observer, active.state);
      return;
    }
    const persisted = await this.#taskStore.loadRun(parsedTaskId);
    if (
      persisted === undefined ||
      (persisted.status !== "running" && persisted.status !== "interrupted" && persisted.status !== "awaiting_review")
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
    this.#active.add(parsedTaskId);
    try {
    const previous = await this.#taskStore.loadRun(parsedTaskId);
    const stoppedBeforeRead = this.#halted.get(parsedTaskId);
    if (stoppedBeforeRead) throw stoppedBeforeRead;
    if (previous === undefined || (previous.status !== "failed" && previous.status !== "interrupted" && previous.status !== "awaiting_review")) {
      throw inputError;
    }
    const resumable = { ...previous };
    delete resumable.error;
    delete resumable.review;
    const running = parseRun({
      ...resumable,
      status: "running",
      updated_at: this.#clock.now().toISOString(),
    });

    let dispatched = false;
    try {
      await this.#writeRuns(async()=>{
        const stopped=this.#halted.get(parsedTaskId);if(stopped)throw stopped;
        await this.#taskStore.saveRun(running);
      });
      const recovered = await this.#initialization?.prepare({ run: running });
      const original = recovered === undefined ? undefined : parsePipelineRequest(recovered);
      if (original && (original.pipeline_id !== running.pipeline_id || original.pipeline_version !== running.pipeline_version)) throw inputError;
      const halted = this.#halted.get(parsedTaskId);
      if (halted) throw halted;
      if ((await this.#taskStore.loadRun(parsedTaskId))?.status !== "running") throw cancellationError;
      const stopped = this.#halted.get(parsedTaskId);
      if (stopped) throw stopped;
      dispatched = true;
      await this.#executeAndPersist(
        running,
        (observer) => this.#execution.resume(parsedTaskId, observer, original),
      );
    } catch (error) {
      if (!dispatched) await this.#preserveUndispatched(running, previous.error ?? undefined);
      throw error;
    }
    } finally {
      this.#active.delete(parsedTaskId);
      this.#halted.delete(parsedTaskId);
    }
  }

  async interrupt(taskId: TaskId): Promise<void> {
    const parsedTaskId = parseTaskId(taskId);
    if (!this.#active.has(parsedTaskId)) return;
    this.#halted.set(parsedTaskId, interruptionError);
    // The adapter must synchronously stop dispatch and join its actual worker.
    // Initialization checks the same marker before it can enter that adapter.
    if (typeof this.#execution.interrupt !== "function") throw interruptionError;
    await this.#execution.interrupt(parsedTaskId);
  }

  async interruptAll(): Promise<readonly TaskId[]> {
    const active = [...this.#active].sort();
    await Promise.all(active.map(taskId => this.interrupt(taskId)));
    return Object.freeze(active);
  }

  /** Host-only terminal projection after the original project publication has been verified. */
  async completeRetainedPublication(expected: TaskRunV1, rawOutput: JsonValue, revalidate: () => Promise<void>): Promise<void> {
    const original = parseRun(expected), taskId = original.task_id, output = structuredClone(rawOutput);
    if (!["short-drama", "image-to-video"].includes(original.pipeline_id) || original.origin?.kind !== "creation" ||
        !["failed", "completed"].includes(original.status) || this.#active.has(taskId)) throw inputError;
    this.#active.add(taskId);
    const check = async () => {
      await revalidate();
      const stopped = this.#halted.get(taskId);
      if (stopped) throw stopped;
      if (canonicalCreationValue((await this.#taskStore.loadRun(taskId)) ?? null) !== canonicalCreationValue(original)) throw executionError;
    };
    try {
      const completion = await this.#writeRuns(async () => {
        await check();
        const records = (await this.#eventJournal.read(taskId)).filter(
          (record): record is Extract<TaskEventRecordV1, { kind: "pipeline" }> => record.kind === "pipeline" && record.task_id === taskId,
        );
        const last = records.at(-1), committed = last?.event.type === "pipeline.completed" ? last : undefined;
        const failure = committed ? records.at(-2) : last;
        if (failure?.event.type !== "pipeline.failed" || failure.event.error.code !== "WORKFLOW_FAILED" || failure.event.error.retryable ||
            original.status === "failed" && canonicalCreationValue(original.error ?? null) !== canonicalCreationValue(failure.event.error) ||
            original.status === "completed" && !committed ||
            committed && (committed.event.type !== "pipeline.completed" || canonicalCreationValue(committed.event.output) !== canonicalCreationValue(output))) throw executionError;
        await check();
        const record = committed ?? await this.#eventJournal.append(taskId, { kind: "pipeline", event: {
          schema_version: 1, sequence: records.reduce((next,row)=>Math.max(next,row.event.sequence+1),0),
          timestamp: this.#clock.now().toISOString(), type: "pipeline.completed", output,
        } });
        if (original.status !== "completed") {
          // Durable event first. An interrupted run write can use the exact event on retry.
          await check();
          const { error: _failure, ...run } = original;
          await this.#taskStore.saveRun(parseRun({ ...run, status: "completed", updated_at: record.event.timestamp }));
        }
        return record;
      });
      await this.#publisher.publish(completion);
    } finally {
      this.#active.delete(taskId);
      this.#halted.delete(taskId);
    }
  }

  // Keep recovery writes ordered with cancellation, terminal saves and shutdown snapshots.
  // The initializer itself runs outside this queue, so cancellation never waits for it.
  #writeRuns<T>(write: () => Promise<T>): Promise<T> {
    const pending = this.#runWrites.then(write);
    this.#runWrites = pending.catch(() => undefined);
    return pending;
  }

  #saveRun(run: TaskRunV1): Promise<void> {
    return this.#writeRuns(() => this.#taskStore.saveRun(run));
  }

  async #preserveUndispatched(running: TaskRunV1, originalError?: OnePixErrorRecord): Promise<void> {
    await this.#writeRuns(async () => {
      if (this.#halted.has(running.task_id)) return;
      const current = await this.#taskStore.loadRun(running.task_id);
      if (this.#halted.has(running.task_id) || current === undefined ||
          canonicalCreationValue(current) !== canonicalCreationValue(running)) return;
      await this.#taskStore.saveRun(parseRun({
        ...running,
        status: "interrupted",
        error: originalError ?? {
          code: "TASK_INTERRUPTED",
          message: "Task initialization failed before dispatch",
          retryable: true,
        },
        updated_at: this.#clock.now().toISOString(),
      }));
    });
  }

  async #executeAndPersist(
    running: TaskRunV1,
    execute: (observer: PipelineExecutionObserver) => Promise<PipelineExecutionOutcome>,
  ): Promise<void> {
    const state: ObserverState = {
      claimedTerminal: undefined,
      durableTerminal: undefined,
      durableTerminalError: undefined,
      persistedTerminal: undefined,
      terminalClaimSettled: undefined,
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

      if (this.#halted.get(running.task_id)?.code === "TASK_INTERRUPTED" || outcome.status === "interrupted") {
        // A genuine terminal already committed before the stop is retained.
        // Ownership loss cannot authorize any new terminal or recovery cleanup.
        state.pendingCompleted = undefined;
        throw interruptionError;
      }
      if (await this.#settleClaimedTerminal(running, state)) return;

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

      if (outcome.status === "awaiting_review") {
        if (!state.durableReview || canonicalCreationValue(state.durableReview) !== canonicalCreationValue(outcome.review)) {
          outcome = { status: "failed", error: executionError };
        } else {
          const review = outcome.review;
          let savedReview = false;
          await this.#writeRuns(async () => {
            const current = await this.#taskStore.loadRun(running.task_id);
            if (state.claimedTerminal || state.durableTerminal || this.#halted.has(running.task_id) || current?.status !== "running") return;
            await this.#taskStore.saveRun(parseRun({ ...running, status: "awaiting_review", review, updated_at: this.#clock.now().toISOString() }));
            savedReview = true;
          });
          if (await this.#settleClaimedTerminal(running, state)) return;
          const current = savedReview ? await this.#taskStore.loadRun(running.task_id) : undefined;
          if (savedReview && !state.claimedTerminal && !state.durableTerminal && !this.#halted.has(running.task_id) &&
            current?.status === "awaiting_review" && canonicalCreationValue(current.review) === canonicalCreationValue(review) && state.pendingReviewRecord) {
            // Publish the original journal record only after consumers can read
            // its exact durable review; never manufacture another review event.
            const record = state.pendingReviewRecord;
            delete state.pendingReviewRecord;
            await this.#publisher.publish(record);
          }
          return;
        }
      }

      if (outcome.status === "completed") {
        try {
          await this.#completion?.complete(running.task_id, async () => {
            const current = await this.#taskStore.loadRun(running.task_id);
            const stopped = this.#halted.get(running.task_id);
            if (stopped) throw stopped;
            if (this.#activeExecutions.get(running.task_id) !== activeExecution ||
                state.claimedTerminal || state.durableTerminal || state.persistedTerminal ||
                !current || canonicalCreationValue(current) !== canonicalCreationValue(running)) {
              throw executionError;
            }
          });
        } catch {
          const stopped = this.#halted.get(running.task_id);
          if (stopped?.code === "TASK_INTERRUPTED") throw interruptionError;
          outcome = stopped ? { error: stopped, status: "cancelled" } : { error: executionError, status: "failed" };
          state.pendingCompleted = undefined;
        }
        if (await this.#settleClaimedTerminal(running, state)) return;
        if (outcome.status === "completed") {
          const completedClaimSettled = Promise.withResolvers<void>();
          state.claimedTerminal = "completed";
          state.terminalClaimSettled = completedClaimSettled.promise;
          try {
            const completed = parseRun({
              ...running,
              status: "completed",
              updated_at: this.#clock.now().toISOString(),
            });
            await this.#saveRun(completed);
            state.persistedTerminal = "completed";
            if (state.pendingCompleted !== undefined) {
              await this.#appendAndPublish(running.task_id, state.pendingCompleted, state);
            }
          } catch (error) {
            if (
              state.durableTerminal === undefined &&
              state.persistedTerminal === undefined &&
              state.claimedTerminal === "completed"
            ) {
              state.claimedTerminal = undefined;
            }
            throw error;
          } finally {
            completedClaimSettled.resolve();
            if (state.terminalClaimSettled === completedClaimSettled.promise) {
              state.terminalClaimSettled = undefined;
            }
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
      const terminalStatus = outcome.status;
      const terminalClaimSettled = Promise.withResolvers<void>();
      state.claimedTerminal = terminalStatus;
      state.terminalClaimSettled = terminalClaimSettled.promise;
      try {
        await this.#saveRun(terminal);
        state.persistedTerminal = terminalStatus;
        await this.#appendAndPublish(running.task_id, {
          event: {
            error: outcome.error,
            schema_version: 1,
            sequence: state.nextPipelineSequence,
            timestamp: this.#clock.now().toISOString(),
            type: terminalStatus === "cancelled" ? "pipeline.cancelled" : "pipeline.failed",
          },
          kind: "pipeline",
        }, state);
      } catch (error) {
        if (
          state.durableTerminal === undefined &&
          state.persistedTerminal === undefined &&
          state.claimedTerminal === terminalStatus
        ) {
          state.claimedTerminal = undefined;
        }
        throw error;
      } finally {
        terminalClaimSettled.resolve();
        if (state.terminalClaimSettled === terminalClaimSettled.promise) {
          state.terminalClaimSettled = undefined;
        }
      }
    } finally {
      if (this.#activeExecutions.get(running.task_id) === activeExecution) {
        this.#activeExecutions.delete(running.task_id);
      }
    }
  }

  async #settleClaimedTerminal(
    running: TaskRunV1,
    state: ObserverState,
  ): Promise<boolean> {
    const terminalClaimSettled = state.terminalClaimSettled;
    if (terminalClaimSettled !== undefined) {
      await terminalClaimSettled;
    }
    if (state.durableTerminal === undefined) {
      return state.persistedTerminal !== undefined;
    }

    state.pendingCompleted = undefined;
    const durableStatus = state.durableTerminal === "pipeline.cancelled"
      ? "cancelled"
      : state.durableTerminal === "pipeline.failed"
        ? "failed"
        : "completed";
    if (state.persistedTerminal === undefined) {
      await this.#saveRun(parseRun({
        ...running,
        ...(durableStatus === "completed" ? {} : {
          error: state.durableTerminalError ?? (
            durableStatus === "cancelled" ? cancellationError : executionError
          ),
        }),
        status: durableStatus,
        updated_at: this.#clock.now().toISOString(),
      }));
      state.persistedTerminal = durableStatus;
    }
    return true;
  }

  #createObserver(taskId: TaskId, state: ObserverState): PipelineExecutionObserver {
    return {
      onEvent: async (payload) => {
        if (this.#halted.get(taskId)?.code === "TASK_INTERRUPTED") return;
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
          if (payload.event.type === "pipeline.cancelled" || payload.event.type === "pipeline.failed") {
            const status = payload.event.type === "pipeline.cancelled" ? "cancelled" : "failed";
            if (
              state.pendingCompleted !== undefined ||
              state.durableTerminal !== undefined ||
              state.claimedTerminal !== undefined
            ) {
              state.rejectedTerminalSequence = true;
              throw executionError;
            }
            state.claimedTerminal = status;
            const claimSettled = Promise.withResolvers<void>();
            state.terminalClaimSettled = claimSettled.promise;
            try {
              await this.#appendAndPublish(taskId, payload, state);
            } catch (error) {
              if (
                state.durableTerminal === undefined &&
                state.persistedTerminal === undefined &&
                state.claimedTerminal === status
              ) {
                state.claimedTerminal = undefined;
              }
              throw error;
            } finally {
              claimSettled.resolve();
              if (state.terminalClaimSettled === claimSettled.promise) {
                state.terminalClaimSettled = undefined;
              }
            }
            return;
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
    while (true) {
      if (state.durableTerminal !== undefined || state.persistedTerminal !== undefined) return;
      const terminalClaimSettled = state.terminalClaimSettled;
      if (terminalClaimSettled !== undefined) {
        await terminalClaimSettled;
        continue;
      }
      if (state.claimedTerminal !== undefined) return;
      break;
    }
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
      state.persistedTerminal !== "cancelled"
    ) {
      const {review: _review, ...withoutReview} = running;
      await this.#saveRun(parseRun({
        ...withoutReview,
        error: cancellationError,
        status: "cancelled",
        updated_at: this.#clock.now().toISOString(),
      }));
      state.persistedTerminal = "cancelled";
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
      claimedTerminal: undefined,
      durableTerminal: undefined,
      durableTerminalError: undefined,
      persistedTerminal: undefined,
      terminalClaimSettled: undefined,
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
      const terminalStatus = payload.event.type === "pipeline.cancelled"
        ? "cancelled"
        : payload.event.type === "pipeline.failed"
        ? "failed"
        : "completed";
      if (
        (state.claimedTerminal !== undefined && state.claimedTerminal !== terminalStatus) ||
        (state.persistedTerminal !== undefined && state.persistedTerminal !== terminalStatus)
      ) {
        state.rejectedTerminalSequence = true;
        throw executionError;
      }
      state.claimedTerminal = terminalStatus;
      state.durableTerminal = payload.event.type as ObserverState["durableTerminal"];
      switch (payload.event.type) {
        case "pipeline.cancelled":
        case "pipeline.failed":
          state.durableTerminalError = payload.event.error;
          await this.#persistObservedTerminal(taskId, payload.event, state);
          break;
        case "pipeline.completed":
          state.durableTerminalError = undefined;
          state.persistedTerminal = "completed";
          break;
      }
    }
    if (payload.kind === "pipeline" && payload.event.type === "pipeline.awaiting_review") {
      state.durableReview = pipelineReviewSchema.parse(payload.event.review);
      state.pendingReviewRecord = record;
      return;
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
    const status = event.type === "pipeline.cancelled" ? "cancelled" : "failed";
    if (state.persistedTerminal === status) return;
    if (state.persistedTerminal !== undefined) throw executionError;
    const current = await this.#taskStore.loadRun(taskId);
    if (current === undefined) throw executionError;
    if (
      current.status !== status ||
      current.error?.code !== event.error.code ||
      current.error.message !== event.error.message ||
      current.error.retryable !== event.error.retryable
    ) {
      const {review: _review, ...withoutReview} = current;
      await this.#saveRun(parseRun({
        ...withoutReview,
        error: event.error,
        status,
        updated_at: this.#clock.now().toISOString(),
      }));
    }
    state.persistedTerminal = status;
  }
}

function normalizeOutcome(value: PipelineExecutionOutcome): PipelineExecutionOutcome {
  if (value.status === "awaiting_review") return { status: "awaiting_review", review: pipelineReviewSchema.parse(value.review) };
  if (value.status === "completed") {
    return value;
  }
  const parsedError = onePixErrorRecordSchema.safeParse(value.error);
  if (!parsedError.success || (value.status !== "cancelled" && value.status !== "failed" && value.status !== "interrupted")) {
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

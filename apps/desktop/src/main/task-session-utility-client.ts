import {
  utilityCommandSchema,
  type TaskSessionApproveRequestV1,
  type TaskSessionCreationBudgetExpandRequestV1,
  type TaskSessionCreationNewIntentRequestV1,

  type TaskSessionCreationPolicyRequestV1,
  type TaskSessionCreationContinueRequestV1,
  type TaskSessionCreationEditRequestV1,
  type TaskSessionCreationUndoRequestV1,
  type TaskSessionCreationRedoRequestV1,
  type TaskSessionCreationConfirmReviewRequestV1,
  type TaskSessionCreationAssessmentRequestV1,
  type TaskSessionCreationSeriesAdoptionRequestV1,

  type TaskSessionCancelRequestV1,
  type TaskSessionCreateAgentRequestV1,
  type TaskSessionCreateManualRequestV1,
  type TaskSessionDeleteRequestV1,
  type TaskSessionDeleteResultV1,
  type TaskSessionDesktopErrorV1,
  type TaskSessionDetailViewV1,
  type TaskSessionGenerateHostRequestV1,
  type TaskSessionGetRequestV1,
  type TaskSessionListRequestV1,
  type TaskSessionPageViewV1,
  type TaskSessionRejectRequestV1,
  type TaskSessionSendRequestV1,
  type TaskSessionSubscriptionEventV1,
  type TaskSessionUpdateRequestV1,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";
import type { TaskSessionId } from "@onepix/domain";

type TaskSessionCommand = Extract<UtilityCommand, { type: `task-session.${string}` }>;
type TaskSessionSuccessEvent = Extract<UtilityEvent, {
  type: "task-session.deleted" | "task-session.detail" | "task-session.listed";
}>;

export interface TaskSessionUtilityClientSupervisor {
  onGenerationDisposed(listener: () => void): () => void;
  onGenerationReady(listener: () => void): () => void;
  request(command: UtilityCommand): void;
  subscribe(listener: (event: UtilityEvent) => void): () => void;
}

export interface TaskSessionUtilityClientDependencies {
  readonly clock: { now(): Date };
  readonly nextRequestId: () => string;
  readonly requestTimeoutMs: number;
  readonly supervisor: TaskSessionUtilityClientSupervisor;
  readonly timer: {
    clearTimeout(handle: unknown): void;
    setTimeout(callback: () => void, delayMs: number): unknown;
  };
}

interface PendingRequest {
  readonly abort: (() => void) | undefined;
  readonly expectedType: TaskSessionSuccessEvent["type"];
  readonly reject: (error: TaskSessionUtilityClientError) => void;
  readonly resolve: (event: TaskSessionSuccessEvent) => void;
  readonly signal: AbortSignal | undefined;
  readonly timeout: unknown;
}

export class TaskSessionUtilityClientError extends Error {
  readonly code: TaskSessionDesktopErrorV1["code"];
  readonly retryable: boolean;

  constructor(code: TaskSessionDesktopErrorV1["code"], retryable: boolean) {
    super("Task session Utility request failed");
    this.code = code;
    this.name = "TaskSessionUtilityClientError";
    this.retryable = retryable;
  }
}

export class TaskSessionUtilityClient {
  readonly #dependencies: TaskSessionUtilityClientDependencies;
  readonly #pending = new Map<string, PendingRequest>();
  readonly #removeDisposed: () => void;
  readonly #removeEvents: () => void;
  readonly #removeReady: () => void;
  readonly #subscriptions = new Map<
    TaskSessionId,
    Set<(event: TaskSessionSubscriptionEventV1) => void>
  >();
  readonly #subscriptionSequences = new Map<TaskSessionId, number>();
  #disposed = false;
  #ready = false;

  hasPendingRequests(): boolean {
    return this.#pending.size > 0;
  }

  constructor(dependencies: TaskSessionUtilityClientDependencies) {
    if (!Number.isSafeInteger(dependencies.requestTimeoutMs) || dependencies.requestTimeoutMs < 1) {
      throw new TypeError("Invalid task session Utility timeout");
    }
    this.#dependencies = dependencies;
    this.#removeEvents = dependencies.supervisor.subscribe((event) => this.#handleEvent(event));
    this.#removeDisposed = dependencies.supervisor.onGenerationDisposed(() => {
      this.#ready = false;
      this.#subscriptionSequences.clear();
      this.#rejectPending(new TaskSessionUtilityClientError("unavailable", true));
    });
    this.#removeReady = dependencies.supervisor.onGenerationReady(() => {
      if (this.#disposed || this.#ready) return;
      this.#ready = true;
      void this.#refreshSubscriptions();
    });
  }

  creationPolicy(request: TaskSessionCreationPolicyRequestV1, signal?: AbortSignal) {
    return this.#detail("task-session.creation-policy", request, signal);
  }

  creationContinue(request: TaskSessionCreationContinueRequestV1, signal?: AbortSignal) {
    return this.#detail("task-session.creation-continue", request, signal);
  }

  creationEdit(request: TaskSessionCreationEditRequestV1, signal?: AbortSignal) {
    return this.#detail("task-session.creation-edit", request, signal);
  }

  creationUndo(request: TaskSessionCreationUndoRequestV1, signal?: AbortSignal) {
    return this.#detail("task-session.creation-undo", request, signal);
  }

  creationRedo(request: TaskSessionCreationRedoRequestV1, signal?: AbortSignal) {
    return this.#detail("task-session.creation-redo", request, signal);
  }

  creationAssessment(request:TaskSessionCreationAssessmentRequestV1,signal?:AbortSignal){return this.#detail("task-session.creation-assessment",request,signal);}
  creationSeriesAdoption(request: TaskSessionCreationSeriesAdoptionRequestV1, signal?: AbortSignal) {
    return this.#detail("task-session.creation-series-adoption", request, signal);
  }
  creationConfirmReview(request: TaskSessionCreationConfirmReviewRequestV1, signal?: AbortSignal) {
    return this.#detail("task-session.creation-confirm-review", request, signal);
  }

  creationBudgetExpand(request: TaskSessionCreationBudgetExpandRequestV1, signal?: AbortSignal) {
    return this.#detail("task-session.creation-budget-expand", request, signal);
  }
  creationNewIntent(request: TaskSessionCreationNewIntentRequestV1, signal?: AbortSignal) {
    return this.#detail("task-session.creation-new-intent", request, signal);
  }

  approve(request: TaskSessionApproveRequestV1, signal?: AbortSignal) {
    return this.#detail("task-session.approve", request, signal);
  }

  cancel(request: TaskSessionCancelRequestV1, signal?: AbortSignal) {
    return this.#detail("task-session.cancel", request, signal);
  }

  createAgent(request: TaskSessionCreateAgentRequestV1, signal?: AbortSignal) {
    return this.#detail("task-session.create-agent", request, signal);
  }

  createManual(request: TaskSessionCreateManualRequestV1, signal?: AbortSignal) {
    return this.#detail("task-session.create-manual", request, signal);
  }

  async delete(
    request: TaskSessionDeleteRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDeleteResultV1> {
    const event = await this.#request(
      "task-session.deleted",
      (metadata) => ({ ...metadata, request, type: "task-session.delete" }),
      signal,
    );
    if (event.type !== "task-session.deleted") throw internalError();
    return event.result;
  }

  generate(request: TaskSessionGenerateHostRequestV1, signal?: AbortSignal) {
    return this.#detail("task-session.generate", request, signal);
  }

  get(request: TaskSessionGetRequestV1, signal?: AbortSignal) {
    return this.#detail("task-session.get", request, signal);
  }

  async list(
    request: TaskSessionListRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionPageViewV1> {
    const event = await this.#request(
      "task-session.listed",
      (metadata) => ({ ...metadata, request, type: "task-session.list" }),
      signal,
    );
    if (event.type !== "task-session.listed") throw internalError();
    return event.page;
  }

  reject(request: TaskSessionRejectRequestV1, signal?: AbortSignal) {
    return this.#detail("task-session.reject", request, signal);
  }

  send(request: TaskSessionSendRequestV1, signal?: AbortSignal) {
    return this.#detail("task-session.send", request, signal);
  }

  update(request: TaskSessionUpdateRequestV1, signal?: AbortSignal) {
    return this.#detail("task-session.update", request, signal);
  }

  subscribe(
    taskSessionId: TaskSessionId,
    listener: (event: TaskSessionSubscriptionEventV1) => void,
  ): () => void {
    if (this.#disposed || typeof listener !== "function") return () => undefined;
    const listeners = this.#subscriptions.get(taskSessionId) ?? new Set();
    listeners.add(listener);
    this.#subscriptions.set(taskSessionId, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.#subscriptions.delete(taskSessionId);
    };
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#ready = false;
    this.#removeEvents();
    this.#removeDisposed();
    this.#removeReady();
    this.#rejectPending(new TaskSessionUtilityClientError("unavailable", true));
    this.#subscriptions.clear();
    this.#subscriptionSequences.clear();
  }

  async #detail(
    type: Exclude<TaskSessionCommand["type"], "task-session.delete" | "task-session.list">,
    request: Exclude<TaskSessionCommand, {
      type: "task-session.delete" | "task-session.list";
    }>["request"],
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1> {
    const event = await this.#request(
      "task-session.detail",
      (metadata) => ({ ...metadata, request, type }),
      signal,
    );
    if (event.type !== "task-session.detail") throw internalError();
    return event.detail;
  }

  #request(
    expectedType: TaskSessionSuccessEvent["type"],
    createCommand: (metadata: {
      readonly request_id: string;
      readonly schema_version: 1;
      readonly timestamp: string;
    }) => unknown,
    signal?: AbortSignal,
  ): Promise<TaskSessionSuccessEvent> {
    if (this.#disposed || !this.#ready) {
      return Promise.reject(new TaskSessionUtilityClientError("unavailable", true));
    }
    if (signal?.aborted === true) {
      return Promise.reject(new TaskSessionUtilityClientError("cancelled", true));
    }
    const requestId = this.#dependencies.nextRequestId();
    if (this.#pending.has(requestId)) return Promise.reject(internalError());
    const command = utilityCommandSchema.safeParse(createCommand({
      request_id: requestId,
      schema_version: 1,
      timestamp: this.#dependencies.clock.now().toISOString(),
    }));
    if (!command.success || !command.data.type.startsWith("task-session.")) {
      return Promise.reject(internalError());
    }
    return new Promise<TaskSessionSuccessEvent>((resolve, reject) => {
      const settleReject = (error: TaskSessionUtilityClientError) => {
        this.#settle(requestId);
        reject(error);
      };
      const abort = signal === undefined
        ? undefined
        : () => settleReject(new TaskSessionUtilityClientError("cancelled", true));
      const timeout = this.#dependencies.timer.setTimeout(
        () => settleReject(new TaskSessionUtilityClientError("unavailable", true)),
        this.#dependencies.requestTimeoutMs,
      );
      this.#pending.set(requestId, {
        abort,
        expectedType,
        reject,
        resolve,
        signal,
        timeout,
      });
      signal?.addEventListener("abort", abort!, { once: true });
      try {
        this.#dependencies.supervisor.request(command.data);
      } catch {
        settleReject(new TaskSessionUtilityClientError("unavailable", true));
      }
    });
  }

  #handleEvent(event: UtilityEvent): void {
    if (this.#disposed) return;
    if (event.type === "task-session.changed") {
      const priorSequence = this.#subscriptionSequences.get(event.event.task_session_id);
      if (priorSequence !== undefined && event.event.sequence <= priorSequence) return;
      this.#subscriptionSequences.set(event.event.task_session_id, event.event.sequence);
      for (const listener of [...(this.#subscriptions.get(event.event.task_session_id) ?? [])]) {
        try {
          Promise.resolve(listener(event.event)).catch(() => undefined);
        } catch {
          // One observer cannot interrupt the Utility event bridge.
        }
      }
      return;
    }
    const pending = this.#pending.get(event.request_id);
    if (pending === undefined) return;
    if (event.type === "task-session.failed") {
      this.#settle(event.request_id);
      pending.reject(new TaskSessionUtilityClientError(
        event.error.code,
        event.error.retryable,
      ));
      return;
    }
    if (![
      "task-session.deleted",
      "task-session.detail",
      "task-session.listed",
    ].includes(event.type)) return;
    if (event.type !== pending.expectedType) {
      this.#settle(event.request_id);
      pending.reject(internalError());
      return;
    }
    this.#settle(event.request_id);
    pending.resolve(event as TaskSessionSuccessEvent);
  }

  #settle(requestId: string): void {
    const pending = this.#pending.get(requestId);
    if (pending === undefined) return;
    this.#pending.delete(requestId);
    this.#dependencies.timer.clearTimeout(pending.timeout);
    if (pending.abort !== undefined) {
      pending.signal?.removeEventListener("abort", pending.abort);
    }
  }

  #rejectPending(error: TaskSessionUtilityClientError): void {
    for (const [requestId, pending] of [...this.#pending]) {
      this.#settle(requestId);
      pending.reject(error);
    }
  }

  async #refreshSubscriptions(): Promise<void> {
    for (const taskSessionId of [...this.#subscriptions.keys()]) {
      if (this.#disposed || !this.#ready) return;
      const sequenceBeforeRefresh = this.#subscriptionSequences.get(taskSessionId);
      try {
        const detail = await this.get({ schema_version: 1, task_session_id: taskSessionId });
        if (this.#disposed || !this.#ready) return;
        if (this.#subscriptionSequences.get(taskSessionId) !== sequenceBeforeRefresh) continue;
        const event: TaskSessionSubscriptionEventV1 = {
          detail,
          schema_version: 1,
          sequence: sequenceBeforeRefresh ?? 0,
          task_session_id: taskSessionId,
          timestamp: this.#dependencies.clock.now().toISOString(),
        };
        for (const listener of [...(this.#subscriptions.get(taskSessionId) ?? [])]) {
          try {
            Promise.resolve(listener(event)).catch(() => undefined);
          } catch {
            // One observer cannot interrupt restart reconciliation.
          }
        }
      } catch {
        // A later durable event or explicit read can refresh this subscription.
      }
    }
  }
}

function internalError(): TaskSessionUtilityClientError {
  return new TaskSessionUtilityClientError("internal_error", false);
}

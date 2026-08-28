import {
  utilityCommandSchema,
  agentActivityRecordStatusEventSchema,
  agentActivityStatusEventSchema,
  type AgentActivityForTaskRequestV1,
  type AgentActivitySnapshotViewV1,
  type AgentApprovalDecisionV1,
  type AgentCurrentSessionValueV1,
  type AgentDesktopErrorV1,
  type AgentDocumentRemoveRequestV1,
  type AgentPlanRequestIpcV1,
  type AgentRejectRequestV1,
  type AgentSessionRequestV1,
  type AgentSessionViewV1,
  type AgentSubscriptionEventV1,
  type RenderStyleAgentCatalogSnapshotV2,
  type RenderStyleAgentProposalV2,
  type RenderStyleAgentRequestV2,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";

const MAX_ISSUED_REQUEST_IDS = 4_096;
const BUDGETED_REQUEST_TIMEOUT_GRACE_MS = 30_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

type AgentCommand = Extract<UtilityCommand, { type: `agent.${string}` }>;
type AgentSuccessEvent = Extract<UtilityEvent, {
  type: "agent.activity-for-task" | "agent.current" | "agent.document-removed" | "agent.render-style-proposed" | "agent.status";
}>;

export interface AgentUtilityClientSupervisor {
  onGenerationDisposed(listener: () => void): () => void;
  onGenerationReady(listener: () => void): () => void;
  request(command: UtilityCommand): void;
  subscribe(listener: (event: UtilityEvent) => void): () => void;
}

export interface AgentUtilityClientDependencies {
  readonly clock: { now(): Date };
  readonly nextRequestId: () => string;
  readonly requestTimeoutMs: number;
  readonly supervisor: AgentUtilityClientSupervisor;
  readonly timer: {
    clearTimeout(handle: unknown): void;
    setTimeout(callback: () => void, delayMs: number): unknown;
  };
}

interface PendingRequest {
  readonly abortListener: (() => void) | undefined;
  readonly command: AgentCommand;
  readonly expectedType: AgentSuccessEvent["type"];
  readonly reject: (error: AgentUtilityClientError) => void;
  readonly resolve: (event: AgentSuccessEvent) => void;
  readonly signal: AbortSignal | undefined;
  remainingTimeoutMs: number;
  timeout: unknown | undefined;
}

export class AgentUtilityClientError extends Error {
  readonly code: AgentDesktopErrorV1["code"];
  readonly retryable: boolean;

  constructor(code: AgentDesktopErrorV1["code"], retryable: boolean) {
    super("Agent request failed");
    this.code = code;
    this.name = "AgentUtilityClientError";
    this.retryable = retryable;
  }
}

export class AgentUtilityClient {
  readonly #dependencies: AgentUtilityClientDependencies;
  readonly #generationDisposedListeners = new Set<() => void>();
  readonly #issuedRequestIds = new Set<string>();
  readonly #pending = new Map<string, PendingRequest>();
  readonly #removeDisposedListener: () => void;
  readonly #removeEventListener: () => void;
  readonly #removeReadyListener: () => void;
  readonly #statusListeners = new Set<(event: AgentSubscriptionEventV1) => void>();
  #disposed = false;
  #ready = false;

  constructor(dependencies: AgentUtilityClientDependencies) {
    if (!Number.isSafeInteger(dependencies.requestTimeoutMs) || dependencies.requestTimeoutMs < 1) {
      throw new TypeError("Invalid Agent Utility timeout");
    }
    this.#dependencies = dependencies;
    this.#removeEventListener = dependencies.supervisor.subscribe(
      (event) => this.#handleEvent(event),
    );
    this.#removeDisposedListener = dependencies.supervisor.onGenerationDisposed(
      () => this.#handleGenerationDisposed(),
    );
    this.#removeReadyListener = dependencies.supervisor.onGenerationReady(
      () => { if (!this.#disposed) this.#ready = true; },
    );
  }

  async plan(
    request: AgentPlanRequestIpcV1,
    signal?: AbortSignal,
  ): Promise<AgentSessionViewV1> {
    return statusSession(await this.#request(
      "agent.status",
      (metadata) => ({ ...metadata, request, type: "agent.plan" }),
      signal,
      budgetedRequestTimeout(this.#dependencies.requestTimeoutMs, request.request.budget.max_time_ms),
    ));
  }

  async activityForTask(
    request: AgentActivityForTaskRequestV1,
    signal?: AbortSignal,
  ): Promise<AgentActivitySnapshotViewV1 | null> {
    const event = await this.#request(
      "agent.activity-for-task",
      (metadata) => ({ ...metadata, ...request, type: "agent.activity-for-task" }),
      signal,
    );
    if (event.type !== "agent.activity-for-task") {
      throw clientError("internal_error", false);
    }
    return event.activity;
  }

  async proposeRenderStyle(
    request: RenderStyleAgentRequestV2,
    snapshot: RenderStyleAgentCatalogSnapshotV2,
    signal?: AbortSignal,
  ): Promise<RenderStyleAgentProposalV2> {
    const event = await this.#request(
      "agent.render-style-proposed",
      (metadata) => ({
        ...metadata,
        request,
        snapshot,
        type: "agent.render-style-propose",
      }),
      signal,
    );
    if (event.type !== "agent.render-style-proposed") {
      throw clientError("internal_error", false);
    }
    return event.proposal;
  }

  async current(signal?: AbortSignal): Promise<AgentCurrentSessionValueV1> {
    const event = await this.#request(
      "agent.current",
      (metadata) => ({ ...metadata, type: "agent.current" }),
      signal,
    );
    if (event.type !== "agent.current") throw clientError("internal_error", false);
    return event.current;
  }

  async cancel(
    request: AgentSessionRequestV1,
    signal?: AbortSignal,
  ): Promise<AgentSessionViewV1> {
    return statusSession(await this.#request(
      "agent.status",
      (metadata) => ({ ...metadata, ...request, type: "agent.cancel" }),
      signal,
    ), request.agent_session_id);
  }

  async approveAndStart(
    decision: AgentApprovalDecisionV1,
    signal?: AbortSignal,
  ): Promise<AgentSessionViewV1> {
    return statusSession(await this.#request(
      "agent.status",
      (metadata) => ({ ...metadata, decision, type: "agent.approve-and-start" }),
      signal,
      budgetedRequestTimeout(this.#dependencies.requestTimeoutMs, decision.budget.max_time_ms),
    ), decision.agent_session_id);
  }

  async reject(
    request: AgentRejectRequestV1,
    signal?: AbortSignal,
  ): Promise<AgentSessionViewV1> {
    return statusSession(await this.#request(
      "agent.status",
      (metadata) => ({ ...metadata, request, type: "agent.reject" }),
      signal,
    ), request.agent_session_id);
  }

  async removeDocument(
    request: AgentDocumentRemoveRequestV1,
    signal?: AbortSignal,
  ): Promise<void> {
    const event = await this.#request(
      "agent.document-removed",
      (metadata) => ({ ...metadata, request, type: "agent.document-remove" }),
      signal,
    );
    if (
      event.type !== "agent.document-removed" ||
      event.document_id !== request.document_id
    ) {
      throw clientError("internal_error", false);
    }
  }

  subscribe(listener: (event: AgentSubscriptionEventV1) => void): () => void {
    if (typeof listener !== "function" || this.#disposed) return () => undefined;
    this.#statusListeners.add(listener);
    return () => this.#statusListeners.delete(listener);
  }

  onGenerationDisposed(listener: () => void): () => void {
    if (typeof listener !== "function" || this.#disposed) return () => undefined;
    this.#generationDisposedListeners.add(listener);
    return () => this.#generationDisposedListeners.delete(listener);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#ready = false;
    this.#removeEventListener();
    this.#removeDisposedListener();
    this.#removeReadyListener();
    this.#rejectPending(clientError("interrupted", true));
    this.#issuedRequestIds.clear();
    this.#statusListeners.clear();
    this.#generationDisposedListeners.clear();
  }

  #request(
    expectedType: AgentSuccessEvent["type"],
    createCommand: (metadata: {
      readonly request_id: string;
      readonly schema_version: 1;
      readonly timestamp: string;
    }) => unknown,
    signal: AbortSignal | undefined,
    timeoutMs = this.#dependencies.requestTimeoutMs,
  ): Promise<AgentSuccessEvent> {
    if (this.#disposed || !this.#ready) {
      return Promise.reject(clientError("unavailable", true));
    }
    if (signal?.aborted === true) {
      return Promise.reject(clientError("cancelled", true));
    }
    if (this.#issuedRequestIds.size >= MAX_ISSUED_REQUEST_IDS) {
      return Promise.reject(clientError("internal_error", false));
    }
    const requestId = this.#dependencies.nextRequestId();
    if (this.#issuedRequestIds.has(requestId)) {
      return Promise.reject(clientError("internal_error", false));
    }
    const parsed = utilityCommandSchema.safeParse(createCommand({
      request_id: requestId,
      schema_version: 1,
      timestamp: this.#dependencies.clock.now().toISOString(),
    }));
    if (!parsed.success || !parsed.data.type.startsWith("agent.")) {
      return Promise.reject(clientError("invalid_request", false));
    }
    const command = parsed.data as AgentCommand;
    this.#issuedRequestIds.add(requestId);

    return new Promise<AgentSuccessEvent>((resolve, reject) => {
      const abortListener = signal === undefined
        ? undefined
        : () => this.#finishRequest(
          requestId,
          () => reject(clientError("cancelled", true)),
        );
      this.#pending.set(requestId, {
        abortListener,
        command,
        expectedType,
        reject,
        resolve,
        remainingTimeoutMs: timeoutMs,
        signal,
        timeout: undefined,
      });
      this.#armRequestTimeout(requestId);
      if (!this.#pending.has(requestId)) return;
      signal?.addEventListener("abort", abortListener!, { once: true });
      try {
        this.#dependencies.supervisor.request(command);
      } catch {
        this.#finishRequest(
          requestId,
          () => reject(clientError("unavailable", true)),
        );
      }
      if (signal?.aborted === true) abortListener?.();
    });
  }

  #handleEvent(event: UtilityEvent): void {
    if (this.#disposed || !event.type.startsWith("agent.")) return;
    if (
      event.type === "agent.status" ||
      event.type === "agent.activity" ||
      event.type === "agent.activity-unavailable"
    ) {
      const subscriptionEvent = event.type === "agent.status"
        ? event.event
        : event.type === "agent.activity"
        ? agentActivityStatusEventSchema.parse({
            event: event.event,
            schema_version: event.schema_version,
          })
        : agentActivityRecordStatusEventSchema.parse({
            activity: event.activity,
            schema_version: event.schema_version,
          });
      for (const listener of [...this.#statusListeners]) {
        notify(listener, subscriptionEvent);
      }
    }
    const pending = this.#pending.get(event.request_id);
    if (pending === undefined) return;
    if (event.type === "agent.failed") {
      this.#finishRequest(event.request_id, () => pending.reject(
        clientError(event.error.code, event.error.retryable),
      ));
      return;
    }
    if (
      (event.type !== "agent.current" &&
        event.type !== "agent.activity-for-task" &&
        event.type !== "agent.document-removed" &&
        event.type !== "agent.render-style-proposed" &&
        event.type !== "agent.status") ||
      event.type !== pending.expectedType
    ) {
      this.#finishRequest(
        event.request_id,
        () => pending.reject(clientError("internal_error", false)),
      );
      return;
    }
    this.#finishRequest(event.request_id, () => pending.resolve(event));
  }

  #armRequestTimeout(requestId: string): void {
    const pending = this.#pending.get(requestId);
    if (pending === undefined) return;
    const delayMs = Math.min(pending.remainingTimeoutMs, MAX_TIMER_DELAY_MS);
    pending.remainingTimeoutMs -= delayMs;
    try {
      pending.timeout = this.#dependencies.timer.setTimeout(() => {
        const current = this.#pending.get(requestId);
        if (current === undefined) return;
        if (current.remainingTimeoutMs > 0) {
          this.#armRequestTimeout(requestId);
          return;
        }
        this.#finishRequest(
          requestId,
          () => current.reject(clientError("interrupted", true)),
        );
      }, delayMs);
    } catch {
      this.#finishRequest(
        requestId,
        () => pending.reject(clientError("interrupted", true)),
      );
    }
  }

  #handleGenerationDisposed(): void {
    if (this.#disposed) return;
    this.#ready = false;
    this.#rejectPending(clientError("interrupted", true));
    this.#issuedRequestIds.clear();
    for (const listener of [...this.#generationDisposedListeners]) notifyDisposed(listener);
  }

  #finishRequest(requestId: string, finish: () => void): void {
    const pending = this.#pending.get(requestId);
    if (pending === undefined) return;
    this.#pending.delete(requestId);
    if (pending.timeout !== undefined) {
      this.#dependencies.timer.clearTimeout(pending.timeout);
    }
    if (pending.abortListener !== undefined) {
      pending.signal?.removeEventListener("abort", pending.abortListener);
    }
    finish();
  }

  #rejectPending(error: AgentUtilityClientError): void {
    for (const [requestId, pending] of [...this.#pending]) {
      this.#finishRequest(requestId, () => pending.reject(error));
    }
  }
}

function budgetedRequestTimeout(baseTimeoutMs: number, budgetTimeMs: number): number {
  return Math.max(baseTimeoutMs, budgetTimeMs + BUDGETED_REQUEST_TIMEOUT_GRACE_MS);
}

function statusSession(
  event: AgentSuccessEvent,
  expectedSessionId?: string,
): AgentSessionViewV1 {
  if (
    event.type !== "agent.status" ||
    (expectedSessionId !== undefined && event.event.session.agent_session_id !== expectedSessionId)
  ) {
    throw clientError("internal_error", false);
  }
  return event.event.session;
}

function clientError(
  code: AgentDesktopErrorV1["code"],
  retryable: boolean,
): AgentUtilityClientError {
  return new AgentUtilityClientError(code, retryable);
}

function notify(
  listener: (event: AgentSubscriptionEventV1) => void,
  event: AgentSubscriptionEventV1,
): void {
  try {
    Promise.resolve(listener(event)).catch(() => undefined);
  } catch {
    // An observer cannot affect request correlation.
  }
}

function notifyDisposed(listener: () => void): void {
  try {
    listener();
  } catch {
    // Generation cleanup remains isolated from observers.
  }
}

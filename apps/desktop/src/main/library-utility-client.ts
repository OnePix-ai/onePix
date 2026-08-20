import {
  utilityCommandSchema,
  type LibraryMutationResultV1,
  type LibraryUtilityErrorV1,
  type LibraryUtilityOperation,
  type RendererLibraryAuditV1,
  type RendererLibraryDetailV1,
  type RendererLibraryListQueryV1,
  type RendererLibraryMutationRequestV1,
  type RendererLibraryPageV1,
  type RendererPendingLibraryApprovalV1,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";

const MAX_ISSUED_REQUEST_IDS = 4_096;
const MAX_PENDING_REQUESTS = 64;
const READ_REQUEST_TIMEOUT_MS = 30_000;
const MUTATION_REQUEST_TIMEOUT_MS = 5 * 60_000;

type LibraryCommand = Extract<UtilityCommand, { type: `library.${string}` }>;
type LibrarySuccessEvent = Extract<
  UtilityEvent,
  {
    type: "library.approved" | "library.denied" | "library.got" |
      "library.history-listed" | "library.listed" | "library.mutated" |
      "library.pending-listed";
  }
>;

export interface LibraryUtilityClientTimer {
  clearTimeout(handle: unknown): void;
  setTimeout(callback: () => void, delayMs: number): unknown;
}

export interface LibraryUtilityClientSupervisor {
  onGenerationDisposed(listener: () => void): () => void;
  onGenerationReady(listener: () => void): () => void;
  request(command: UtilityCommand): void;
  subscribe(listener: (event: UtilityEvent) => void): () => void;
}

export interface LibraryUtilityClientDependencies {
  readonly clock: { now(): Date };
  readonly nextRequestId: () => string;
  readonly supervisor: LibraryUtilityClientSupervisor;
  readonly timer: LibraryUtilityClientTimer;
}

interface PendingRequest {
  readonly abortListener: (() => void) | undefined;
  readonly command: LibraryCommand;
  readonly expectedType: LibrarySuccessEvent["type"];
  readonly operation: LibraryUtilityOperation;
  readonly reject: (error: LibraryUtilityClientError) => void;
  readonly resolve: (event: LibrarySuccessEvent) => void;
  readonly signal: AbortSignal | undefined;
  readonly timeout: unknown;
}

export class LibraryUtilityClientError extends Error {
  readonly code: LibraryUtilityErrorV1["code"];
  readonly retryable: boolean;

  constructor(code: LibraryUtilityErrorV1["code"], retryable: boolean) {
    super("Library request failed");
    this.code = code;
    this.name = "LibraryUtilityClientError";
    this.retryable = retryable;
  }
}

export class LibraryUtilityClient {
  readonly #dependencies: LibraryUtilityClientDependencies;
  readonly #issuedRequestIds = new Set<string>();
  readonly #pending = new Map<string, PendingRequest>();
  readonly #removeDisposedListener: () => void;
  readonly #removeEventListener: () => void;
  readonly #removeReadyListener: () => void;
  #disposed = false;
  #ready = false;

  constructor(dependencies: LibraryUtilityClientDependencies) {
    this.#dependencies = dependencies;
    this.#removeEventListener = dependencies.supervisor.subscribe(
      (event) => this.#handleEvent(event),
    );
    this.#removeDisposedListener = dependencies.supervisor.onGenerationDisposed(
      () => this.#handleGenerationDisposed(),
    );
    this.#removeReadyListener = dependencies.supervisor.onGenerationReady(
      () => this.#handleGenerationReady(),
    );
  }

  async list(
    query: RendererLibraryListQueryV1,
    signal?: AbortSignal,
  ): Promise<RendererLibraryPageV1> {
    const event = await this.#request(
      "library.listed",
      "list",
      (metadata) => ({ ...metadata, query, type: "library.list" }),
      signal,
      READ_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "library.listed") throw clientError("STORAGE_FAILED", false);
    return event.page;
  }

  async get(
    recordId: string,
    signal?: AbortSignal,
  ): Promise<RendererLibraryDetailV1> {
    const event = await this.#request(
      "library.got",
      "get",
      (metadata) => ({ ...metadata, record_id: recordId, type: "library.get" }),
      signal,
      READ_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "library.got") throw clientError("STORAGE_FAILED", false);
    return event.detail;
  }

  async history(
    recordId: string,
    signal?: AbortSignal,
  ): Promise<readonly RendererLibraryAuditV1[]> {
    const event = await this.#request(
      "library.history-listed",
      "history",
      (metadata) => ({
        ...metadata,
        record_id: recordId,
        type: "library.history",
      }),
      signal,
      READ_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "library.history-listed") {
      throw clientError("STORAGE_FAILED", false);
    }
    return event.audit;
  }

  async mutate(
    request: RendererLibraryMutationRequestV1,
    signal?: AbortSignal,
  ): Promise<LibraryMutationResultV1> {
    const event = await this.#request(
      "library.mutated",
      "mutate",
      (metadata) => ({ ...metadata, request, type: "library.mutate" }),
      signal,
      MUTATION_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "library.mutated") {
      throw clientError("STORAGE_FAILED", false);
    }
    return event.result;
  }

  async approve(
    approvalId: string,
    signal?: AbortSignal,
  ): Promise<LibraryMutationResultV1> {
    const event = await this.#request(
      "library.approved",
      "approve",
      (metadata) => ({
        ...metadata,
        approval_id: approvalId,
        type: "library.approve",
      }),
      signal,
      MUTATION_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "library.approved") {
      throw clientError("STORAGE_FAILED", false);
    }
    return event.result;
  }

  async deny(
    approvalId: string,
    signal?: AbortSignal,
  ): Promise<{ readonly denied: true }> {
    const event = await this.#request(
      "library.denied",
      "deny",
      (metadata) => ({
        ...metadata,
        approval_id: approvalId,
        type: "library.deny",
      }),
      signal,
      MUTATION_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "library.denied") {
      throw clientError("STORAGE_FAILED", false);
    }
    return event.result;
  }

  async pending(
    signal?: AbortSignal,
  ): Promise<readonly RendererPendingLibraryApprovalV1[]> {
    const event = await this.#request(
      "library.pending-listed",
      "pending",
      (metadata) => ({ ...metadata, type: "library.pending" }),
      signal,
      READ_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "library.pending-listed") {
      throw clientError("STORAGE_FAILED", false);
    }
    return event.approvals;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#ready = false;
    this.#removeEventListener();
    this.#removeDisposedListener();
    this.#removeReadyListener();
    this.#rejectPending(clientError("TASK_INTERRUPTED", true));
  }

  #request(
    expectedType: LibrarySuccessEvent["type"],
    operation: LibraryUtilityOperation,
    createCommand: (
      metadata: {
        readonly request_id: string;
        readonly schema_version: 1;
        readonly timestamp: string;
      },
    ) => unknown,
    signal: AbortSignal | undefined,
    timeoutMs: number,
  ): Promise<LibrarySuccessEvent> {
    if (this.#disposed || !this.#ready) {
      return Promise.reject(clientError("TASK_INTERRUPTED", true));
    }
    if (signal?.aborted === true) {
      return Promise.reject(clientError("TASK_CANCELLED", true));
    }
    if (this.#pending.size >= MAX_PENDING_REQUESTS) {
      return Promise.reject(clientError("STORAGE_FAILED", false));
    }
    if (this.#issuedRequestIds.size >= MAX_ISSUED_REQUEST_IDS) {
      return Promise.reject(clientError("STORAGE_FAILED", false));
    }

    const requestId = this.#dependencies.nextRequestId();
    if (this.#issuedRequestIds.has(requestId)) {
      return Promise.reject(clientError("STORAGE_FAILED", false));
    }
    const parsed = utilityCommandSchema.safeParse(createCommand({
      request_id: requestId,
      schema_version: 1,
      timestamp: this.#dependencies.clock.now().toISOString(),
    }));
    if (!parsed.success || !parsed.data.type.startsWith("library.")) {
      return Promise.reject(clientError("INPUT_INVALID", false));
    }
    const command = parsed.data as LibraryCommand;
    this.#issuedRequestIds.add(requestId);

    return new Promise<LibrarySuccessEvent>((resolve, reject) => {
      const abortListener = signal === undefined
        ? undefined
        : () => this.#cancelRequest(
          requestId,
          clientError("TASK_CANCELLED", true),
        );
      let timeout: unknown;
      try {
        timeout = this.#dependencies.timer.setTimeout(
          () => this.#cancelRequest(
            requestId,
            clientError("TASK_INTERRUPTED", true),
          ),
          timeoutMs,
        );
      } catch {
        reject(clientError("TASK_INTERRUPTED", true));
        return;
      }
      this.#pending.set(requestId, {
        abortListener,
        command,
        expectedType,
        operation,
        reject,
        resolve,
        signal,
        timeout,
      });
      if (abortListener !== undefined) {
        signal?.addEventListener("abort", abortListener, { once: true });
      }
      try {
        this.#dependencies.supervisor.request(command);
      } catch {
        this.#finishRequest(
          requestId,
          () => reject(clientError("TASK_INTERRUPTED", true)),
        );
      }
      if (signal?.aborted === true) abortListener?.();
    });
  }

  #handleEvent(event: UtilityEvent): void {
    if (this.#disposed || !event.type.startsWith("library.")) return;
    const pending = this.#pending.get(event.request_id);
    if (pending === undefined) return;
    if (event.type === "library.failed") {
      this.#finishRequest(event.request_id, () => pending.reject(
        event.operation === pending.operation
          ? clientError(event.error.code, event.error.retryable)
          : clientError("STORAGE_FAILED", false),
      ));
      return;
    }
    if (
      (event.type !== "library.approved" &&
        event.type !== "library.denied" &&
        event.type !== "library.got" &&
        event.type !== "library.history-listed" &&
        event.type !== "library.listed" &&
        event.type !== "library.mutated" &&
        event.type !== "library.pending-listed") ||
      event.type !== pending.expectedType
    ) {
      this.#finishRequest(
        event.request_id,
        () => pending.reject(clientError("STORAGE_FAILED", false)),
      );
      return;
    }
    this.#finishRequest(event.request_id, () => pending.resolve(event));
  }

  #cancelRequest(requestId: string, error: LibraryUtilityClientError): void {
    const pending = this.#pending.get(requestId);
    if (pending === undefined) return;
    this.#finishRequest(requestId, () => pending.reject(error));
    try {
      this.#dependencies.supervisor.request(pending.command);
    } catch {
      // The request is already terminal locally; a disposed generation needs no signal.
    }
  }

  #finishRequest(requestId: string, finish: () => void): void {
    const pending = this.#pending.get(requestId);
    if (pending === undefined) return;
    this.#pending.delete(requestId);
    this.#dependencies.timer.clearTimeout(pending.timeout);
    if (pending.abortListener !== undefined) {
      pending.signal?.removeEventListener("abort", pending.abortListener);
    }
    finish();
  }

  #handleGenerationDisposed(): void {
    if (this.#disposed) return;
    this.#ready = false;
    this.#rejectPending(clientError("TASK_INTERRUPTED", true));
  }

  #handleGenerationReady(): void {
    if (!this.#disposed) this.#ready = true;
  }

  #rejectPending(error: LibraryUtilityClientError): void {
    for (const [requestId, pending] of [...this.#pending]) {
      this.#finishRequest(requestId, () => pending.reject(error));
    }
  }
}

function clientError(
  code: LibraryUtilityErrorV1["code"],
  retryable: boolean,
): LibraryUtilityClientError {
  return new LibraryUtilityClientError(code, retryable);
}

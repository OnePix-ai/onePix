import {
  utilityCommandSchema,
  type HistoryDeleteResultV1,
  type HistoryExportGrantV1,
  type HistoryExportResultV1,
  type HistoryListQueryV1,
  type HistoryPageV1,
  type HistoryUtilityDetailV1,
  type HistoryUtilityErrorV1,
  type HistoryVideoSaveGrantV1,
  type CloudDownloadRequestV1,
  type CloudDownloadResultV1,
  type HistoryVideoSaveResultV1,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";
import type { TaskId } from "@onepix/domain";

const MAX_ISSUED_REQUEST_IDS = 4_096;
const MUTATION_REQUEST_TIMEOUT_MS = 5 * 60 * 1_000;
// Recovery can include a status query, three 120s transfers and local media verification.
const DOWNLOAD_REQUEST_TIMEOUT_MS = 15 * 60 * 1_000;

type HistoryCommand = Extract<
  UtilityCommand,
  {
    type: "history.delete" | "history.export" | "history.get" |
      "history.list" | "history.recover-download" | "history.save-video";
  }
>;
type HistorySuccessEvent = Extract<
  UtilityEvent,
  {
    type: "history.deleted" | "history.exported" | "history.got" |
      "history.listed" | "history.download-recovered" | "history.video-saved";
  }
>;

export interface HistoryUtilityClientTimer {
  clearTimeout(handle: unknown): void;
  setTimeout(callback: () => void, delayMs: number): unknown;
}

export interface HistoryUtilityClientSupervisor {
  onGenerationDisposed(listener: () => void): () => void;
  onGenerationReady(listener: () => void): () => void;
  request(command: UtilityCommand): void;
  subscribe(listener: (event: UtilityEvent) => void): () => void;
}

export interface HistoryUtilityClientDependencies {
  readonly clock: { now(): Date };
  readonly nextRequestId: () => string;
  readonly requestTimeoutMs: number;
  readonly supervisor: HistoryUtilityClientSupervisor;
  readonly timer: HistoryUtilityClientTimer;
}

interface PendingRequest {
  readonly abortListener: (() => void) | undefined;
  readonly command: HistoryCommand;
  readonly expectedType: HistorySuccessEvent["type"];
  readonly operation: "delete" | "export" | "get" | "import" | "list" |
    "recover-download" | "save-video";
  readonly reject: (error: HistoryUtilityClientError) => void;
  readonly resolve: (event: HistorySuccessEvent) => void;
  readonly signal: AbortSignal | undefined;
  readonly timeout: unknown;
}

export class HistoryUtilityClientError extends Error {
  readonly code: HistoryUtilityErrorV1["code"];
  readonly retryable: boolean;

  constructor(code: HistoryUtilityErrorV1["code"], retryable: boolean) {
    super("History request failed");
    this.code = code;
    this.name = "HistoryUtilityClientError";
    this.retryable = retryable;
  }
}

export class HistoryUtilityClient {
  readonly #dependencies: HistoryUtilityClientDependencies;
  readonly #issuedRequestIds = new Set<string>();
  readonly #pending = new Map<string, PendingRequest>();
  readonly #removeDisposedListener: () => void;
  readonly #removeEventListener: () => void;
  readonly #removeReadyListener: () => void;
  #disposed = false;
  #ready = false;

  constructor(dependencies: HistoryUtilityClientDependencies) {
    if (
      !Number.isSafeInteger(dependencies.requestTimeoutMs) ||
      dependencies.requestTimeoutMs <= 0
    ) {
      throw new TypeError("Invalid History Utility timeout");
    }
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
    query: HistoryListQueryV1,
    signal?: AbortSignal,
  ): Promise<HistoryPageV1> {
    const event = await this.#request(
      "history.listed",
      "list",
      (metadata) => ({ ...metadata, query, type: "history.list" }),
      signal,
    );
    if (event.type !== "history.listed") {
      throw clientError("STORAGE_FAILED", false);
    }
    return event.page;
  }

  async get(
    taskId: TaskId,
    signal?: AbortSignal,
  ): Promise<HistoryUtilityDetailV1> {
    const event = await this.#request(
      "history.got",
      "get",
      (metadata) => ({ ...metadata, task_id: taskId, type: "history.get" }),
      signal,
    );
    if (event.type !== "history.got") {
      throw clientError("STORAGE_FAILED", false);
    }
    return event.detail;
  }

  async deleteTask(
    taskId: TaskId,
    signal?: AbortSignal,
  ): Promise<HistoryDeleteResultV1> {
    const event = await this.#request(
      "history.deleted",
      "delete",
      (metadata) => ({ ...metadata, task_id: taskId, type: "history.delete" }),
      signal,
      MUTATION_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "history.deleted") {
      throw clientError("STORAGE_FAILED", false);
    }
    return event.result;
  }

  async exportTask(
    grant: HistoryExportGrantV1,
    signal?: AbortSignal,
  ): Promise<HistoryExportResultV1> {
    const event = await this.#request(
      "history.exported",
      "export",
      (metadata) => ({ ...metadata, grant, type: "history.export" }),
      signal,
      MUTATION_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "history.exported") {
      throw clientError("STORAGE_FAILED", false);
    }
    return event.result;
  }

  async recoverDownload(
    input: CloudDownloadRequestV1,
    signal?: AbortSignal,
  ): Promise<CloudDownloadResultV1> {
    const event = await this.#request(
      "history.download-recovered",
      "recover-download",
      (metadata) => ({ ...metadata, input, type: "history.recover-download" }),
      signal,
      DOWNLOAD_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "history.download-recovered" ||
        event.result.task_id !== input.task_id ||
        ("cloud_task_key" in input && event.result.cloud_task_key !== input.cloud_task_key)) {
      throw clientError("STORAGE_FAILED", false);
    }
    return event.result;
  }

  async saveVideo(
    grant: HistoryVideoSaveGrantV1,
    signal?: AbortSignal,
  ): Promise<HistoryVideoSaveResultV1> {
    const event = await this.#request(
      "history.video-saved",
      "save-video",
      (metadata) => ({ ...metadata, grant, type: "history.save-video" }),
      signal,
      MUTATION_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "history.video-saved") {
      throw clientError("STORAGE_FAILED", false);
    }
    return event.result;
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
    expectedType: HistorySuccessEvent["type"],
    operation: PendingRequest["operation"],
    createCommand: (
      metadata: {
        readonly request_id: string;
        readonly schema_version: 1;
        readonly timestamp: string;
      },
    ) => unknown,
    signal: AbortSignal | undefined,
    timeoutMs = this.#dependencies.requestTimeoutMs,
  ): Promise<HistorySuccessEvent> {
    if (this.#disposed || !this.#ready) {
      return Promise.reject(clientError("TASK_INTERRUPTED", true));
    }
    if (signal?.aborted === true) {
      return Promise.reject(clientError("TASK_CANCELLED", true));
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
    if (
      !parsed.success ||
      (parsed.data.type !== "history.delete" &&
        parsed.data.type !== "history.export" &&
        parsed.data.type !== "history.get" &&
        parsed.data.type !== "history.list" &&
        parsed.data.type !== "history.recover-download" &&
        parsed.data.type !== "history.save-video")
    ) {
      return Promise.reject(clientError("INPUT_INVALID", false));
    }
    const command = parsed.data;
    this.#issuedRequestIds.add(requestId);

    return new Promise<HistorySuccessEvent>((resolve, reject) => {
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
    if (this.#disposed || !event.type.startsWith("history.")) return;
    const pending = this.#pending.get(event.request_id);
    if (pending === undefined) return;
    if (event.type === "history.failed") {
      const matchesOperation = event.operation === pending.operation;
      this.#finishRequest(event.request_id, () => pending.reject(
        matchesOperation
          ? clientError(event.error.code, event.error.retryable)
          : clientError("STORAGE_FAILED", false),
      ));
      return;
    }
    if (
      (event.type !== "history.listed" &&
        event.type !== "history.deleted" &&
        event.type !== "history.exported" &&
        event.type !== "history.got" &&
        event.type !== "history.download-recovered" &&
        event.type !== "history.video-saved") ||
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

  #cancelRequest(requestId: string, error: HistoryUtilityClientError): void {
    const pending = this.#pending.get(requestId);
    if (pending === undefined) return;
    this.#finishRequest(requestId, () => pending.reject(error));
    try {
      this.#dependencies.supervisor.request(pending.command);
    } catch {
      // The local request is already terminal; a stopped generation needs no signal.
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

  #rejectPending(error: HistoryUtilityClientError): void {
    for (const [requestId, pending] of [...this.#pending]) {
      this.#finishRequest(requestId, () => pending.reject(error));
    }
  }
}

function clientError(
  code: HistoryUtilityErrorV1["code"],
  retryable: boolean,
): HistoryUtilityClientError {
  return new HistoryUtilityClientError(code, retryable);
}

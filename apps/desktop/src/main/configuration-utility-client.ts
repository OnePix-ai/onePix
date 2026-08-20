import {
  utilityCommandSchema,
  type ConfigurationUtilityErrorV1,
  type ConfigurationUtilityOperation,
  type RenderStyleCatalogV1,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";
import type {
  ProjectId,
  RenderStyleCreateInputV1,
  RenderStyleRecordV1,
  RenderStyleRemoveInputV1,
  RenderStyleUpdateInputV1,
  TaskTemplateCreateInputV1,
  TaskTemplateRecordV1,
  TaskTemplateRemoveInputV1,
  TaskTemplateUpdateInputV1,
} from "@onepix/domain";

const MAX_ISSUED_REQUEST_IDS = 4_096;
const MAX_PENDING_REQUESTS = 64;
const READ_REQUEST_TIMEOUT_MS = 30_000;
const MUTATION_REQUEST_TIMEOUT_MS = 5 * 60_000;

type ConfigurationCommand = Extract<UtilityCommand, { type: `configuration.${string}` }>;
type ConfigurationSuccessEvent = Extract<UtilityEvent, {
  type:
    | "configuration.task-template.listed"
    | "configuration.task-template.created"
    | "configuration.task-template.updated"
    | "configuration.task-template.removed"
    | "configuration.render-style.listed"
    | "configuration.render-style.created"
    | "configuration.render-style.updated"
    | "configuration.render-style.removed";
}>;

export interface ConfigurationUtilityClientTimer {
  clearTimeout(handle: unknown): void;
  setTimeout(callback: () => void, delayMs: number): unknown;
}

export interface ConfigurationUtilityClientSupervisor {
  onGenerationDisposed(listener: () => void): () => void;
  onGenerationReady(listener: () => void): () => void;
  request(command: UtilityCommand): void;
  subscribe(listener: (event: UtilityEvent) => void): () => void;
}

export interface ConfigurationUtilityClientDependencies {
  readonly clock: { now(): Date };
  readonly nextRequestId: () => string;
  readonly supervisor: ConfigurationUtilityClientSupervisor;
  readonly timer: ConfigurationUtilityClientTimer;
}

interface PendingRequest {
  readonly abortListener: (() => void) | undefined;
  readonly command: ConfigurationCommand;
  readonly expectedType: ConfigurationSuccessEvent["type"];
  readonly operation: ConfigurationUtilityOperation;
  readonly reject: (error: ConfigurationUtilityClientError) => void;
  readonly resolve: (event: ConfigurationSuccessEvent) => void;
  readonly signal: AbortSignal | undefined;
  readonly timeout: unknown;
}

export class ConfigurationUtilityClientError extends Error {
  constructor(
    readonly code: ConfigurationUtilityErrorV1["code"],
    readonly retryable: boolean,
  ) {
    super("Configuration request failed");
    this.name = "ConfigurationUtilityClientError";
  }
}

export class ConfigurationUtilityClient {
  readonly #dependencies: ConfigurationUtilityClientDependencies;
  readonly #issuedRequestIds = new Set<string>();
  readonly #pending = new Map<string, PendingRequest>();
  readonly #removeDisposedListener: () => void;
  readonly #removeEventListener: () => void;
  readonly #removeReadyListener: () => void;
  #disposed = false;
  #ready = false;

  constructor(dependencies: ConfigurationUtilityClientDependencies) {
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

  async listTaskTemplates(
    projectId?: ProjectId,
    signal?: AbortSignal,
  ): Promise<readonly TaskTemplateRecordV1[]> {
    const event = await this.#request(
      "configuration.task-template.listed",
      "task-template.list",
      (metadata) => ({
        ...metadata,
        ...(projectId === undefined ? {} : { project_id: projectId }),
        type: "configuration.task-template.list",
      }),
      signal,
      READ_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "configuration.task-template.listed") throw storageError();
    return event.templates;
  }

  async createTaskTemplate(
    input: TaskTemplateCreateInputV1,
    signal?: AbortSignal,
  ): Promise<TaskTemplateRecordV1> {
    const event = await this.#request(
      "configuration.task-template.created",
      "task-template.create",
      (metadata) => ({ ...metadata, input, type: "configuration.task-template.create" }),
      signal,
      MUTATION_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "configuration.task-template.created") throw storageError();
    return event.record;
  }

  async updateTaskTemplate(
    input: TaskTemplateUpdateInputV1,
    signal?: AbortSignal,
  ): Promise<TaskTemplateRecordV1> {
    const event = await this.#request(
      "configuration.task-template.updated",
      "task-template.update",
      (metadata) => ({ ...metadata, input, type: "configuration.task-template.update" }),
      signal,
      MUTATION_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "configuration.task-template.updated") throw storageError();
    return event.record;
  }

  async removeTaskTemplate(
    input: TaskTemplateRemoveInputV1,
    signal?: AbortSignal,
  ): Promise<{ readonly removed: true }> {
    const event = await this.#request(
      "configuration.task-template.removed",
      "task-template.remove",
      (metadata) => ({ ...metadata, input, type: "configuration.task-template.remove" }),
      signal,
      MUTATION_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "configuration.task-template.removed") throw storageError();
    return event.result;
  }

  async listRenderStyles(signal?: AbortSignal): Promise<RenderStyleCatalogV1> {
    const event = await this.#request(
      "configuration.render-style.listed",
      "render-style.list",
      (metadata) => ({ ...metadata, type: "configuration.render-style.list" }),
      signal,
      READ_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "configuration.render-style.listed") throw storageError();
    return event.styles;
  }

  async createRenderStyle(
    input: RenderStyleCreateInputV1,
    signal?: AbortSignal,
  ): Promise<RenderStyleRecordV1> {
    const event = await this.#request(
      "configuration.render-style.created",
      "render-style.create",
      (metadata) => ({ ...metadata, input, type: "configuration.render-style.create" }),
      signal,
      MUTATION_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "configuration.render-style.created") throw storageError();
    return event.record;
  }

  async updateRenderStyle(
    input: RenderStyleUpdateInputV1,
    signal?: AbortSignal,
  ): Promise<RenderStyleRecordV1> {
    const event = await this.#request(
      "configuration.render-style.updated",
      "render-style.update",
      (metadata) => ({ ...metadata, input, type: "configuration.render-style.update" }),
      signal,
      MUTATION_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "configuration.render-style.updated") throw storageError();
    return event.record;
  }

  async removeRenderStyle(
    input: RenderStyleRemoveInputV1,
    signal?: AbortSignal,
  ): Promise<{ readonly removed: true }> {
    const event = await this.#request(
      "configuration.render-style.removed",
      "render-style.remove",
      (metadata) => ({ ...metadata, input, type: "configuration.render-style.remove" }),
      signal,
      MUTATION_REQUEST_TIMEOUT_MS,
    );
    if (event.type !== "configuration.render-style.removed") throw storageError();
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
    expectedType: ConfigurationSuccessEvent["type"],
    operation: ConfigurationUtilityOperation,
    createCommand: (metadata: {
      readonly request_id: string;
      readonly schema_version: 1;
      readonly timestamp: string;
    }) => unknown,
    signal: AbortSignal | undefined,
    timeoutMs: number,
  ): Promise<ConfigurationSuccessEvent> {
    if (this.#disposed || !this.#ready) {
      return Promise.reject(clientError("TASK_INTERRUPTED", true));
    }
    if (signal?.aborted === true) {
      return Promise.reject(clientError("TASK_CANCELLED", true));
    }
    if (
      this.#pending.size >= MAX_PENDING_REQUESTS ||
      this.#issuedRequestIds.size >= MAX_ISSUED_REQUEST_IDS
    ) return Promise.reject(storageError());

    const requestId = this.#dependencies.nextRequestId();
    if (this.#issuedRequestIds.has(requestId)) return Promise.reject(storageError());
    const parsed = utilityCommandSchema.safeParse(createCommand({
      request_id: requestId,
      schema_version: 1,
      timestamp: this.#dependencies.clock.now().toISOString(),
    }));
    if (!parsed.success || !parsed.data.type.startsWith("configuration.")) {
      return Promise.reject(clientError("CONFIGURATION_INPUT_INVALID", false));
    }
    const command = parsed.data as ConfigurationCommand;
    this.#issuedRequestIds.add(requestId);

    return new Promise<ConfigurationSuccessEvent>((resolve, reject) => {
      const abortListener = signal === undefined
        ? undefined
        : () => this.#cancelRequest(requestId, clientError("TASK_CANCELLED", true));
      let timeout: unknown;
      try {
        timeout = this.#dependencies.timer.setTimeout(
          () => this.#cancelRequest(requestId, clientError("TASK_INTERRUPTED", true)),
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
      if (abortListener !== undefined) signal?.addEventListener("abort", abortListener, { once: true });
      try {
        this.#dependencies.supervisor.request(command);
      } catch {
        this.#finishRequest(requestId, () => reject(clientError("TASK_INTERRUPTED", true)));
      }
      if (signal?.aborted === true) abortListener?.();
    });
  }

  #handleEvent(event: UtilityEvent): void {
    if (this.#disposed || !event.type.startsWith("configuration.")) return;
    const pending = this.#pending.get(event.request_id);
    if (pending === undefined) return;
    if (event.type === "configuration.failed") {
      this.#finishRequest(event.request_id, () => pending.reject(
        event.operation === pending.operation
          ? clientError(event.error.code, event.error.retryable)
          : storageError(),
      ));
      return;
    }
    if (event.type !== pending.expectedType) {
      this.#finishRequest(event.request_id, () => pending.reject(storageError()));
      return;
    }
    this.#finishRequest(event.request_id, () => pending.resolve(event as ConfigurationSuccessEvent));
  }

  #cancelRequest(requestId: string, error: ConfigurationUtilityClientError): void {
    const pending = this.#pending.get(requestId);
    if (pending === undefined) return;
    this.#finishRequest(requestId, () => pending.reject(error));
    try {
      this.#dependencies.supervisor.request(pending.command);
    } catch {
      // The request is already terminal locally; duplicate delivery is only a cancellation signal.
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
    this.#issuedRequestIds.clear();
  }

  #handleGenerationReady(): void {
    if (!this.#disposed) this.#ready = true;
  }

  #rejectPending(error: ConfigurationUtilityClientError): void {
    for (const [requestId, pending] of [...this.#pending]) {
      this.#finishRequest(requestId, () => pending.reject(error));
    }
  }
}

function clientError(
  code: ConfigurationUtilityErrorV1["code"],
  retryable: boolean,
): ConfigurationUtilityClientError {
  return new ConfigurationUtilityClientError(code, retryable);
}

function storageError(): ConfigurationUtilityClientError {
  return clientError("CONFIGURATION_STORAGE_UNAVAILABLE", false);
}

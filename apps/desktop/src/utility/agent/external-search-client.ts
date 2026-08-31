import {
  externalSearchBridgeMessageSchema,
  externalSearchBridgeResponseSchema,
  externalSearchRequestIdSchema,
  searchConnectorIdSchema,
  utilityCommandSchema,
  type SearchConnectorId,
  type UtilityCommand,
} from "@onepix/contracts";
import {
  webSearchRequestSchema,
  webSearchResultPageSchema,
  type WebSearchPort,
  type WebSearchRequestV1,
  type WebSearchResultPageV1,
} from "@onepix/research";

import {
  externalSearchBridgeCommandSchema,
  type ExternalSearchMessagePort,
} from "../../shared/external-search-bridge.js";

type PortListener = (...args: unknown[]) => void;
interface Timer {
  clearTimeout(handle: unknown): void;
  setTimeout(callback: () => void, delayMs: number): unknown;
}
interface Pending {
  readonly abort: () => void;
  readonly reject: (error: unknown) => void;
  readonly resolve: (value: unknown) => void;
  readonly signal: AbortSignal;
  readonly timeout: unknown;
}

export class ExternalSearchBridgeClient implements WebSearchPort {
  readonly #issued = new Set<string>();
  readonly #pending = new Map<string, Pending>();
  readonly #timer: Timer;
  #closeListener: PortListener | undefined;
  #disposed = false;
  #messageListener: PortListener | undefined;
  #port: ExternalSearchMessagePort | undefined;

  constructor(private readonly dependencies: {
    readonly nextRequestId: () => string;
    readonly timeoutMs: number;
    readonly timer?: Timer;
  }) {
    if (!Number.isSafeInteger(dependencies.timeoutMs) || dependencies.timeoutMs <= 0) {
      throw new TypeError("Invalid external search timeout");
    }
    this.#timer = dependencies.timer ?? {
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    };
  }

  attach(command: UtilityCommand, port: ExternalSearchMessagePort): void {
    utilityCommandSchema.parse(externalSearchBridgeCommandSchema.parse(command));
    if (this.#disposed || this.#port !== undefined) {
      closePort(port);
      throw new Error("External search bridge is unavailable");
    }
    this.#port = port;
    this.#messageListener = (event) => this.#handle(messageData(event));
    this.#closeListener = () => this.#terminate(new Error("External search bridge closed"), false);
    port.on("message", this.#messageListener);
    port.on("close", this.#closeListener);
    port.start();
  }

  search(request: WebSearchRequestV1, signal: AbortSignal): Promise<WebSearchResultPageV1> {
    return this.#search(undefined, request, signal);
  }

  searchAdmitted(
    connectors: readonly SearchConnectorId[],
    request: WebSearchRequestV1,
    signal: AbortSignal,
  ): Promise<WebSearchResultPageV1> {
    const admitted = searchConnectorIdSchema.array().min(1).max(2).parse(connectors);
    return this.#search(admitted, request, signal);
  }

  #search(
    connectors: readonly SearchConnectorId[] | undefined,
    request: WebSearchRequestV1,
    signal: AbortSignal,
  ): Promise<WebSearchResultPageV1> {
    if (this.#disposed || this.#port === undefined) {
      return Promise.reject(new Error("External search bridge is unavailable"));
    }
    if (signal.aborted) return Promise.reject(abortError());
    if (this.#pending.size >= 16 || this.#issued.size >= 256) {
      return Promise.reject(new Error("External search request limit reached"));
    }
    const requestId = externalSearchRequestIdSchema.parse(this.dependencies.nextRequestId());
    if (this.#issued.has(requestId)) return Promise.reject(new Error("External search request ID was reused"));
    this.#issued.add(requestId);
    const message = externalSearchBridgeMessageSchema.parse({
      ...(connectors === undefined ? {} : { connectors }),
      request: webSearchRequestSchema.parse(request),
      request_id: requestId,
      schema_version: 1,
    });
    let resolve!: (value: unknown) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<unknown>((accept, decline) => { resolve = accept; reject = decline; });
    const abort = (): void => {
      const pending = this.#take(requestId);
      if (pending === undefined) return;
      try {
        this.#port?.postMessage(externalSearchBridgeMessageSchema.parse({
          request_id: requestId,
          schema_version: 1,
          type: "cancel",
        }));
      } catch { /* local cancellation is authoritative */ }
      pending.reject(abortError());
    };
    const timeout = this.#timer.setTimeout(() => {
      this.#take(requestId)?.reject(new Error("External search operation timed out"));
    }, this.dependencies.timeoutMs);
    this.#pending.set(requestId, { abort, reject, resolve, signal, timeout });
    signal.addEventListener("abort", abort, { once: true });
    this.#port.postMessage(message);
    return promise.then((value) => webSearchResultPageSchema.parse(value));
  }

  available(): Promise<readonly SearchConnectorId[]> {
    if (this.#disposed || this.#port === undefined) {
      return Promise.reject(new Error("External search bridge is unavailable"));
    }
    if (this.#pending.size >= 16 || this.#issued.size >= 256) {
      return Promise.reject(new Error("External search request limit reached"));
    }
    const requestId = externalSearchRequestIdSchema.parse(this.dependencies.nextRequestId());
    if (this.#issued.has(requestId)) {
      return Promise.reject(new Error("External search request ID was reused"));
    }
    this.#issued.add(requestId);
    const signal = new AbortController().signal;
    let resolve!: (value: unknown) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<unknown>((accept, decline) => { resolve = accept; reject = decline; });
    const abort = (): void => undefined;
    const timeout = this.#timer.setTimeout(() => {
      this.#take(requestId)?.reject(new Error("External search operation timed out"));
    }, this.dependencies.timeoutMs);
    this.#pending.set(requestId, { abort, reject, resolve, signal, timeout });
    this.#port.postMessage(externalSearchBridgeMessageSchema.parse({
      request_id: requestId,
      schema_version: 1,
      type: "availability",
    }));
    return promise.then((value) =>
      Object.freeze(searchConnectorIdSchema.array().max(2).parse(value))
    );
  }

  dispose(): void { this.#terminate(new Error("External search bridge disposed"), true); }

  #handle(value: unknown): void {
    const parsed = externalSearchBridgeResponseSchema.safeParse(value);
    if (!parsed.success) return this.#terminate(new Error("External search bridge protocol failed"), true);
    const pending = this.#take(parsed.data.request_id);
    if (pending === undefined) return;
    if (parsed.data.status === "failed") {
      pending.reject(new Error(`External search operation failed: ${parsed.data.error.code}`));
    } else if (parsed.data.status === "available") pending.resolve(parsed.data.connectors);
    else pending.resolve(parsed.data.result);
  }

  #take(requestId: string): Pending | undefined {
    const pending = this.#pending.get(requestId);
    if (pending === undefined) return undefined;
    this.#pending.delete(requestId);
    this.#timer.clearTimeout(pending.timeout);
    pending.signal.removeEventListener("abort", pending.abort);
    return pending;
  }

  #terminate(error: Error, close: boolean): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const port = this.#port;
    this.#port = undefined;
    if (port !== undefined && this.#messageListener !== undefined) port.off("message", this.#messageListener);
    if (port !== undefined && this.#closeListener !== undefined) port.off("close", this.#closeListener);
    for (const id of [...this.#pending.keys()]) this.#take(id)?.reject(error);
    if (close && port !== undefined) closePort(port);
  }
}

function messageData(value: unknown): unknown {
  return value !== null && typeof value === "object" && "data" in value
    ? Reflect.get(value, "data")
    : value;
}
function abortError(): DOMException {
  return new DOMException("External search operation was cancelled", "AbortError");
}
function closePort(port: ExternalSearchMessagePort): void {
  try { port.close(); } catch { /* best effort */ }
}

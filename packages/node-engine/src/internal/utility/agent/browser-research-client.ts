import {
  creatorResearchBridgeInputSchema, creatorResearchResultSchema, type CreatorResearchRequestV1, type CreatorResearchResultV1,
  browserResearchBridgeMessageSchema,
  browserResearchBridgeResponseSchema,
  browserResearchRequestIdSchema,
  utilityCommandSchema,
  type UtilityCommand,
} from "@onepix/contracts";
import {
  browserCloseRequestSchema,
  browserCloseResultSchema,
  browserFindRequestSchema,
  browserFindResultSchema,
  browserFollowRequestSchema,
  browserOpenRequestSchema,
  browserPageSnapshotSchema,
  browserReadRequestSchema,
  type BrowserCloseRequestV1,
  type BrowserFindRequestV1,
  type BrowserFindResultV1,
  type BrowserFollowRequestV1,
  type BrowserOpenRequestV1,
  type BrowserPageSnapshotV1,
  type BrowserReadRequestV1,
  type BrowserResearchPort,
} from "@onepix/research";

import {
  browserResearchBridgeCommandSchema,
  type BrowserResearchMessagePort,
} from "../../shared/browser-research-bridge.js";

const maximumPendingRequests = 32;
type Operation = "creator" | "close" | "find" | "follow" | "open" | "read";
type PortListener = (...args: unknown[]) => void;

export interface BrowserResearchClientTimer {
  clearTimeout(handle: unknown): void;
  setTimeout(callback: () => void, delayMs: number): unknown;
}

export interface BrowserResearchBridgeClientDependencies {
  readonly nextRequestId: () => string;
  readonly timeoutMs: number;
  readonly creatorTimeoutMs?: (action: string) => number;
  readonly timer?: BrowserResearchClientTimer;
}

interface PendingRequest {
  readonly sequence: number;
  readonly abortListener: () => void;
  readonly operation: Operation;
  readonly reject: (error: unknown) => void;
  readonly resolve: (value: unknown) => void;
  readonly signal: AbortSignal;
  readonly timeout: unknown;
}

export class BrowserResearchBridgeClient implements BrowserResearchPort {
  readonly #dependencies: BrowserResearchBridgeClientDependencies;
  #sequence = 0;
  readonly #pending = new Map<string, PendingRequest>();
  readonly #timer: BrowserResearchClientTimer;
  #closeListener: PortListener | undefined;
  #disposed = false;
  #messageListener: PortListener | undefined;
  #port: BrowserResearchMessagePort | undefined;

  constructor(dependencies: BrowserResearchBridgeClientDependencies) {
    if (!Number.isSafeInteger(dependencies.timeoutMs) || dependencies.timeoutMs <= 0) {
      throw new TypeError("Invalid browser research bridge timeout");
    }
    this.#dependencies = dependencies;
    this.#timer = dependencies.timer ?? {
      clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
      setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
    };
  }

  get pendingCount(): number {
    return this.#pending.size;
  }

  attach(commandValue: UtilityCommand, port: BrowserResearchMessagePort): void {
    try {
      utilityCommandSchema.parse(browserResearchBridgeCommandSchema.parse(commandValue));
    } catch (error) {
      closePort(port);
      throw error;
    }
    if (this.#disposed || this.#port !== undefined) {
      closePort(port);
      throw new Error("Browser research bridge is unavailable");
    }
    this.#port = port;
    this.#messageListener = (event) => this.#handleResponse(messageData(event));
    this.#closeListener = () => this.#terminate(new Error("Browser research bridge closed"), false);
    port.on("message", this.#messageListener);
    port.on("close", this.#closeListener);
    port.start();
  }

  open(request: BrowserOpenRequestV1, signal: AbortSignal): Promise<BrowserPageSnapshotV1> {
    return this.#request("open", browserOpenRequestSchema.parse(request), signal)
      .then((value) => browserPageSnapshotSchema.parse(value));
  }

  read(request: BrowserReadRequestV1, signal: AbortSignal): Promise<BrowserPageSnapshotV1> {
    return this.#request("read", browserReadRequestSchema.parse(request), signal)
      .then((value) => browserPageSnapshotSchema.parse(value));
  }

  find(request: BrowserFindRequestV1, signal: AbortSignal): Promise<BrowserFindResultV1> {
    return this.#request("find", browserFindRequestSchema.parse(request), signal)
      .then((value) => browserFindResultSchema.parse(value));
  }

  follow(request: BrowserFollowRequestV1, signal: AbortSignal): Promise<BrowserPageSnapshotV1> {
    return this.#request("follow", browserFollowRequestSchema.parse(request), signal)
      .then((value) => browserPageSnapshotSchema.parse(value));
  }

  close(request: BrowserCloseRequestV1, signal: AbortSignal): Promise<{ readonly closed: true }> {
    return this.#request("close", browserCloseRequestSchema.parse(request), signal)
      .then((value) => browserCloseResultSchema.parse(value));
  }

  creator(request:CreatorResearchRequestV1,phase:"dispatch"|"lookup",signal:AbortSignal):Promise<CreatorResearchResultV1>{
    return this.#request("creator",creatorResearchBridgeInputSchema.parse({request,phase}),signal,phase==="dispatch"?this.#dependencies.creatorTimeoutMs?.(request.command.id):undefined).then(value=>creatorResearchResultSchema.parse(value));
  }

  dispose(): void {
    this.#terminate(new Error("Browser research bridge disposed"), true);
  }

  #request(operation: Operation, request: unknown, signal: AbortSignal, timeoutMs=this.#dependencies.timeoutMs): Promise<unknown> {
    if (this.#disposed || this.#port === undefined) {
      return Promise.reject(new Error("Browser research bridge is unavailable"));
    }
    if (signal.aborted) return Promise.reject(abortError());
    if (this.#pending.size >= maximumPendingRequests || this.#sequence >= Number.MAX_SAFE_INTEGER) {
      return Promise.reject(new Error("Browser research request limit reached"));
    }
    let requestId: string;
    try {
      requestId = browserResearchRequestIdSchema.parse(this.#dependencies.nextRequestId());
    } catch {
      return Promise.reject(new Error("Browser research request is invalid"));
    }
    if (this.#pending.has(requestId)) {
      return Promise.reject(new Error("Browser research request ID was reused"));
    }
    const sequence = ++this.#sequence;
    const message = browserResearchBridgeMessageSchema.parse({
      operation: { request, type: operation },
      request_id: requestId,
      sequence,
      schema_version: 1,
    });
    let resolvePromise!: (value: unknown) => void;
    let rejectPromise!: (error: unknown) => void;
    const promise = new Promise<unknown>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });
    const cancelRemote = (): void => {
      try {
        this.#port?.postMessage(browserResearchBridgeMessageSchema.parse({
          request_id: requestId, sequence, schema_version: 1, type: "cancel",
        }));
      } catch {
        // Local cancellation remains authoritative after transport loss.
      }
    };
    const abortListener = (): void => {
      const pending = this.#take(requestId);
      if (pending === undefined) return;
      cancelRemote();
      pending.reject(abortError());
    };
    const timeout = this.#timer.setTimeout(() => {
      const pending = this.#take(requestId);
      if (pending === undefined) return;
      cancelRemote();
      pending.reject(new Error("Browser research operation timed out"));
    }, timeoutMs);
    this.#pending.set(requestId, {
      sequence,
      abortListener,
      operation,
      reject: rejectPromise,
      resolve: resolvePromise,
      signal,
      timeout,
    });
    signal.addEventListener("abort", abortListener, { once: true });
    try {
      this.#port.postMessage(message);
    } catch {
      this.#take(requestId)?.reject(new Error("Browser research bridge closed"));
    }
    return promise;
  }

  #handleResponse(value: unknown): void {
    const parsed = browserResearchBridgeResponseSchema.safeParse(value);
    if (!parsed.success) {
      this.#terminate(new Error("Browser research bridge protocol failed"), true);
      return;
    }
    const candidate = this.#pending.get(parsed.data.request_id);
    if (candidate?.sequence !== parsed.data.sequence) return;
    const pending = this.#take(parsed.data.request_id);
    if (pending === undefined) return;
    if (parsed.data.status === "failed") {
      pending.reject(new Error(`Browser research operation failed: ${parsed.data.error.code}`));
      return;
    }
    if (parsed.data.operation !== pending.operation) {
      pending.reject(new Error("Browser research bridge protocol failed"));
      this.#terminate(new Error("Browser research bridge protocol failed"), true);
      return;
    }
    pending.resolve(parsed.data.result);
  }

  #take(requestId: string): PendingRequest | undefined {
    const pending = this.#pending.get(requestId);
    if (pending === undefined) return undefined;
    this.#pending.delete(requestId);
    this.#timer.clearTimeout(pending.timeout);
    pending.signal.removeEventListener("abort", pending.abortListener);
    return pending;
  }

  #terminate(error: Error, close: boolean): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const port = this.#port;
    this.#port = undefined;
    if (port !== undefined && this.#messageListener !== undefined) {
      port.off("message", this.#messageListener);
    }
    if (port !== undefined && this.#closeListener !== undefined) {
      port.off("close", this.#closeListener);
    }
    this.#messageListener = undefined;
    this.#closeListener = undefined;
    for (const requestId of [...this.#pending.keys()]) this.#take(requestId)?.reject(error);
    if (close && port !== undefined) closePort(port);
  }
}

function messageData(event: unknown): unknown {
  if (event !== null && typeof event === "object" && "data" in event) {
    return (event as { readonly data: unknown }).data;
  }
  return event;
}

function abortError(): DOMException {
  return new DOMException("Browser research operation was cancelled", "AbortError");
}

function closePort(port: BrowserResearchMessagePort): void {
  try { port.close(); } catch { /* best effort */ }
}

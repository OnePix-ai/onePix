import type { CreatorResearchHost } from "./creator-research-host.js";
import {
  browserResearchBridgeMessageSchema,
  browserResearchBridgeResponseSchema,
  type BrowserResearchBridgeRequestV1,
} from "@onepix/contracts";
import type { BrowserResearchPort } from "@onepix/research";

import {
  browserResearchBridgeCommandSchema,
  type BrowserResearchBridgeCommand,
  type BrowserResearchMessagePort,
} from "../shared/browser-research-bridge.js";

const maximumPendingRequests = 32;
type PortListener = (...args: unknown[]) => void;

export interface BrowserResearchService extends BrowserResearchPort {
  dispose(): void;
}

interface PendingOperation {
  readonly sequence: number;
  readonly controller: AbortController;
  readonly operation: BrowserResearchBridgeRequestV1["operation"]["type"];
}

interface BrowserResearchGenerationPort {
  close(): void;
}

export interface BrowserResearchBridgeGenerationDependencies {
  readonly browser: BrowserResearchService;
  readonly creator?: Pick<CreatorResearchHost,"execute"|"lookup"> & Partial<Pick<CreatorResearchHost,"dispose">>;
  readonly command: BrowserResearchBridgeCommand;
  readonly createChannel: () => {
    readonly port1: BrowserResearchMessagePort;
    readonly port2: BrowserResearchGenerationPort;
  };
  readonly transfer: (
    command: BrowserResearchBridgeCommand,
    port: BrowserResearchGenerationPort,
  ) => void;
}

export class BrowserResearchBridgeHost {
  readonly #browser: BrowserResearchService;
  #highestSequence = 0;
  #inFlight = 0;
  readonly #pending = new Map<string, PendingOperation>();
  #closeListener: PortListener | undefined;
  #disposed = false;
  #messageListener: PortListener | undefined;
  #port: BrowserResearchMessagePort | undefined;

  constructor(browser: BrowserResearchService, readonly creator?: Pick<CreatorResearchHost,"execute"|"lookup"> & Partial<Pick<CreatorResearchHost,"dispose">>) {
    this.#browser = browser;
  }

  attach(port: BrowserResearchMessagePort): void {
    if (this.#disposed || this.#port !== undefined) {
      closePort(port);
      throw new Error("Browser research bridge is unavailable");
    }
    this.#messageListener = (event) => this.#handleMessage(messageData(event));
    this.#closeListener = () => this.#dispose(false);
    this.#port = port;
    try {
      port.on("message", this.#messageListener);
      port.on("close", this.#closeListener);
      port.start();
    } catch (error) {
      this.#dispose(true);
      throw error;
    }
  }

  dispose(): void {
    this.#dispose(true);
  }

  #handleMessage(value: unknown): void {
    if (this.#disposed) return;
    const parsed = browserResearchBridgeMessageSchema.safeParse(value);
    if (!parsed.success) {
      this.#dispose(true);
      return;
    }
    if ("type" in parsed.data && parsed.data.type === "cancel") {
      const pending = this.#pending.get(parsed.data.request_id);
      if (pending !== undefined && pending.sequence === parsed.data.sequence) {
        this.#pending.delete(parsed.data.request_id);
        pending.controller.abort();
      }
      return;
    }
    if (!("operation" in parsed.data)) {
      this.#dispose(true);
      return;
    }
    if (
      this.#inFlight >= maximumPendingRequests ||
      parsed.data.sequence <= this.#highestSequence ||
      this.#pending.has(parsed.data.request_id)
    ) {
      this.#dispose(true);
      return;
    }
    this.#highestSequence = parsed.data.sequence;
    const controller = new AbortController();
    const pending: PendingOperation = {
      sequence: parsed.data.sequence,
      controller,
      operation: parsed.data.operation.type,
    };
    this.#pending.set(parsed.data.request_id, pending);
    this.#inFlight++;
    void this.#execute(parsed.data, pending);
  }

  async #execute(
    request: BrowserResearchBridgeRequestV1,
    pending: PendingOperation,
  ): Promise<void> {
    try {
      const result = request.operation.type === "creator"
        ? await this.#creatorOperation(request.operation.request,pending.controller.signal)
        : await executeOperation(
        this.#browser,
        request,
        pending.controller.signal,
      );
      if (!this.#isCurrent(request.request_id, pending)) return;
      this.#post({
        operation: request.operation.type,
        request_id: request.request_id,
        sequence: request.sequence,
        result,
        schema_version: 1,
        status: "completed",
      });
    } catch (error) {
      if (!this.#isCurrent(request.request_id, pending)) return;
      this.#post({
        error: {
          code: failureCode(error),
          message: "Browser research operation failed",
        },
        request_id: request.request_id,
        sequence: request.sequence,
        schema_version: 1,
        status: "failed",
      });
    } finally {
      this.#inFlight--;
      if (this.#pending.get(request.request_id) === pending) {
        this.#pending.delete(request.request_id);
      }
    }
  }

  async #creatorOperation(input:Extract<BrowserResearchBridgeRequestV1["operation"],{type:"creator"}>["request"],signal:AbortSignal){
    if(!this.creator)throw Error("Creator research is unavailable");
    signal.throwIfAborted();
    return input.phase==="lookup"?(await this.creator.lookup(input.request))??null:this.creator.execute(input.request,signal);
  }

  #isCurrent(requestId: string, pending: PendingOperation): boolean {
    return !this.#disposed && this.#pending.get(requestId) === pending;
  }

  #post(response: unknown): void {
    try {
      this.#port?.postMessage(browserResearchBridgeResponseSchema.parse(response));
    } catch {
      this.#dispose(true);
    }
  }

  #dispose(close: boolean): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const pending of this.#pending.values()) pending.controller.abort();
    this.#pending.clear();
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
    this.#browser.dispose();this.creator?.dispose?.();
    if (close && port !== undefined) closePort(port);
  }
}

export function openBrowserResearchBridgeGeneration(
  dependencies: BrowserResearchBridgeGenerationDependencies,
): BrowserResearchBridgeHost {
  const command = browserResearchBridgeCommandSchema.parse(dependencies.command);
  const host = new BrowserResearchBridgeHost(dependencies.browser,dependencies.creator);
  let channel:
    | ReturnType<BrowserResearchBridgeGenerationDependencies["createChannel"]>
    | undefined;
  try {
    channel = dependencies.createChannel();
    host.attach(channel.port1);
    dependencies.transfer(command, channel.port2);
    return host;
  } catch (error) {
    host.dispose();
    if (channel !== undefined) {
      closePort(channel.port1);
      closePort(channel.port2);
    }
    throw error;
  }
}

async function executeOperation(
  browser: BrowserResearchPort,
  request: BrowserResearchBridgeRequestV1,
  signal: AbortSignal,
): Promise<unknown> {
  switch (request.operation.type) {
    case "open":
      return await browser.open(request.operation.request, signal);
    case "read":
      return await browser.read(request.operation.request, signal);
    case "find":
      return await browser.find(request.operation.request, signal);
    case "follow":
      return await browser.follow(request.operation.request, signal);
    case "close":
      return await browser.close(request.operation.request, signal);
  }
}

function failureCode(error: unknown):
  | "cancelled"
  | "extraction_failed"
  | "page_limit"
  | "page_not_found"
  | "timeout"
  | "unavailable"
  | "unsafe_url" {
  if (error instanceof DOMException && error.name === "AbortError") return "cancelled";
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  if (message.includes("timed out") || message.includes("timeout")) return "timeout";
  if (message.includes("page limit")) return "page_limit";
  if (message.includes("page") && message.includes("not found")) return "page_not_found";
  if (
    message.includes("url") ||
    message.includes("address") ||
    message.includes("hostname") ||
    message.includes("https")
  ) return "unsafe_url";
  if (message.includes("extract") || message.includes("snapshot")) {
    return "extraction_failed";
  }
  return "unavailable";
}

function messageData(value: unknown): unknown {
  return value !== null && typeof value === "object" && "data" in value
    ? Reflect.get(value, "data")
    : undefined;
}

function closePort(port: { close(): void }): void {
  try {
    port.close();
  } catch {
    // A transferred or already closed port cannot be reused.
  }
}

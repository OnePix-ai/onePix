import {
  externalSearchBridgeMessageSchema,
  externalSearchBridgeResponseSchema,
  searchConnectorIdSchema,
  type ExternalSearchBridgeRequestV1,
  type SearchConnectorId,
} from "@onepix/contracts";
import { ExternalSearchError } from "@onepix/provider-adapters";
import type { WebSearchPort } from "@onepix/research";

import {
  externalSearchBridgeCommandSchema,
  type ExternalSearchBridgeCommand,
  type ExternalSearchMessagePort,
} from "../shared/external-search-bridge.js";

const maximumPendingRequests = 16;
type PortListener = (...args: unknown[]) => void;

interface PendingSearch { readonly controller: AbortController; readonly sequence: number }
interface GenerationPort { close(): void }

interface ExternalSearchBridgePort extends WebSearchPort {
  availableConnectors(): Promise<readonly SearchConnectorId[]>;
  searchAdmitted?(
    connectors: readonly SearchConnectorId[],
    request: Parameters<WebSearchPort["search"]>[0],
    signal: AbortSignal,
  ): ReturnType<WebSearchPort["search"]>;
}

export class ExternalSearchBridgeHost {
  #highestSequence = 0;
  #inFlight = 0;
  readonly #pending = new Map<string, PendingSearch>();
  #closeListener: PortListener | undefined;
  #disposed = false;
  #messageListener: PortListener | undefined;
  #port: ExternalSearchMessagePort | undefined;

  constructor(private readonly search: ExternalSearchBridgePort) {}

  attach(port: ExternalSearchMessagePort): void {
    if (this.#disposed || this.#port !== undefined) {
      closePort(port);
      throw new Error("External search bridge is unavailable");
    }
    this.#messageListener = (event) => this.#handleMessage(messageData(event));
    this.#closeListener = () => this.#dispose(false);
    this.#port = port;
    port.on("message", this.#messageListener);
    port.on("close", this.#closeListener);
    port.start();
  }

  dispose(): void { this.#dispose(true); }

  #handleMessage(value: unknown): void {
    if (this.#disposed) return;
    const parsed = externalSearchBridgeMessageSchema.safeParse(value);
    if (!parsed.success) return this.#dispose(true);
    if ("type" in parsed.data && parsed.data.type === "availability") {
      if (
        this.#inFlight >= maximumPendingRequests ||
        parsed.data.sequence <= this.#highestSequence ||
        this.#pending.has(parsed.data.request_id)
      ) return this.#dispose(true);
      this.#highestSequence = parsed.data.sequence;
      const pending = { controller: new AbortController(), sequence: parsed.data.sequence };
      this.#pending.set(parsed.data.request_id, pending);
      this.#inFlight++;
      void this.#executeAvailability(parsed.data.request_id, pending);
      return;
    }
    if ("type" in parsed.data) {
      const pending = this.#pending.get(parsed.data.request_id);
      if (pending !== undefined && pending.sequence === parsed.data.sequence) {
        this.#pending.delete(parsed.data.request_id);
        pending.controller.abort();
      }
      return;
    }
    if (
      this.#inFlight >= maximumPendingRequests ||
      parsed.data.sequence <= this.#highestSequence ||
      this.#pending.has(parsed.data.request_id)
    ) return this.#dispose(true);
    this.#highestSequence = parsed.data.sequence;
    const pending = { controller: new AbortController(), sequence: parsed.data.sequence };
    this.#pending.set(parsed.data.request_id, pending);
    this.#inFlight++;
    void this.#execute(parsed.data, pending);
  }

  async #execute(request: ExternalSearchBridgeRequestV1, pending: PendingSearch): Promise<void> {
    try {
      const result = request.connectors !== undefined && this.search.searchAdmitted !== undefined
        ? await this.search.searchAdmitted(
            request.connectors,
            request.request,
            pending.controller.signal,
          )
        : await this.search.search(request.request, pending.controller.signal);
      if (this.#pending.get(request.request_id) !== pending || this.#disposed) return;
      this.#post({
        request_id: request.request_id,
        sequence: pending.sequence,
        result,
        schema_version: 1,
        status: "completed",
      });
    } catch (error) {
      if (this.#pending.get(request.request_id) !== pending || this.#disposed) return;
      this.#post({
        error: { code: failureCode(error), message: "External search operation failed" },
        request_id: request.request_id,
        sequence: pending.sequence,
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

  async #executeAvailability(requestId: string, pending: PendingSearch): Promise<void> {
    try {
      const connectors = [...await this.search.availableConnectors()].map((id) =>
        searchConnectorIdSchema.parse(id)
      );
      if (this.#pending.get(requestId) !== pending || this.#disposed) return;
      this.#post({ connectors, request_id: requestId, sequence: pending.sequence, schema_version: 1, status: "available" });
    } catch {
      if (this.#pending.get(requestId) !== pending || this.#disposed) return;
      this.#post({
        error: { code: "unavailable", message: "External search operation failed" },
        request_id: requestId, sequence: pending.sequence,
        schema_version: 1,
        status: "failed",
      });
    } finally {
      this.#inFlight--;
      if (this.#pending.get(requestId) === pending) this.#pending.delete(requestId);
    }
  }

  #post(value: unknown): void {
    try { this.#port?.postMessage(externalSearchBridgeResponseSchema.parse(value)); }
    catch { this.#dispose(true); }
  }

  #dispose(close: boolean): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const pending of this.#pending.values()) pending.controller.abort();
    this.#pending.clear();
    const port = this.#port;
    this.#port = undefined;
    if (port !== undefined && this.#messageListener !== undefined) port.off("message", this.#messageListener);
    if (port !== undefined && this.#closeListener !== undefined) port.off("close", this.#closeListener);
    this.#messageListener = undefined;
    this.#closeListener = undefined;
    if (close && port !== undefined) closePort(port);
  }
}

export function openExternalSearchBridgeGeneration(dependencies: {
  readonly command: ExternalSearchBridgeCommand;
  readonly createChannel: () => {
    readonly port1: ExternalSearchMessagePort;
    readonly port2: GenerationPort;
  };
  readonly search: ExternalSearchBridgePort;
  readonly transfer: (command: ExternalSearchBridgeCommand, port: GenerationPort) => void;
}): ExternalSearchBridgeHost {
  const command = externalSearchBridgeCommandSchema.parse(dependencies.command);
  const host = new ExternalSearchBridgeHost(dependencies.search);
  let channel: ReturnType<typeof dependencies.createChannel> | undefined;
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

function failureCode(error: unknown) {
  if (error instanceof ExternalSearchError) {
    return error.code === "cancelled" ? "cancelled" : error.code;
  }
  if (error instanceof DOMException && error.name === "AbortError") return "cancelled";
  return "unavailable";
}

function messageData(value: unknown): unknown {
  return value !== null && typeof value === "object" && "data" in value
    ? Reflect.get(value, "data")
    : value;
}

function closePort(port: { close(): void }): void {
  try { port.close(); } catch { /* best effort */ }
}

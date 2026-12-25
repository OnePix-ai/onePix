import {
  renderBridgeTerminalSchema,
  utilityCommandSchema,
  utilityEventSchema,
  type RenderRequestedPayload,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";
import { missingGlyphMessage, type RenderResult } from "@onepix/media";

import type {
  UtilityTransferPort,
} from "../utility-supervisor.js";

type PortListener = (...args: unknown[]) => void;

export interface MainBridgeMessagePort extends UtilityTransferPort {
  close(): void;
  off(event: "close" | "message", listener: PortListener): void;
  on(event: "close" | "message", listener: PortListener): void;
  postMessage(message: unknown): void;
  start(): void;
}

interface NativeRenderHost {
  render(payload: RenderRequestedPayload, signal: AbortSignal): Promise<RenderResult>;
  close(): Promise<void>;
}

interface MainBridgeSupervisor {
  transferRenderPort(
    command: UtilityCommand,
    port: UtilityTransferPort,
  ): void;
}

export interface MainRenderBridgeDependencies {
  readonly clock: { now(): Date };
  readonly createChannel: () => {
    readonly port1: MainBridgeMessagePort;
    readonly port2: MainBridgeMessagePort;
  };
  readonly host: NativeRenderHost;
  readonly supervisor: MainBridgeSupervisor;
}

interface ActiveBridge {
  readonly controller: AbortController;
  port: MainBridgeMessagePort | undefined;
}

export class MainRenderBridge {
  readonly #active = new Map<string, ActiveBridge>();
  readonly #dependencies: MainRenderBridgeDependencies;
  #disposed = false;

  constructor(dependencies: MainRenderBridgeDependencies) {
    this.#dependencies = dependencies;
  }

  async handle(value: UtilityEvent): Promise<void> {
    const event = utilityEventSchema.parse(value);
    if (event.type !== "render.requested") {
      throw new TypeError("Expected render.requested event");
    }
    if (this.#disposed) {
      throw new Error("Main render bridge is disposed");
    }
    if (this.#active.has(event.request_id)) {
      throw new Error("Duplicate active render request");
    }
    const active: ActiveBridge = {
      controller: new AbortController(),
      port: undefined,
    };
    this.#active.set(event.request_id, active);
    try {
      await this.#run(event, active);
    } finally {
      if (this.#active.get(event.request_id) === active) {
        this.#active.delete(event.request_id);
      }
    }
  }

  async dispose(): Promise<void> {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    for (const active of this.#active.values()) {
      abort(active.controller, "Main render bridge disposed");
      closePort(active.port);
    }
    await this.#dependencies.host.close();
  }

  async #run(
    event: Extract<UtilityEvent, { type: "render.requested" }>,
    active: ActiveBridge,
  ): Promise<void> {
    let port1: MainBridgeMessagePort | undefined;
    let port2: MainBridgeMessagePort | undefined;
    let transferred = false;
    let remoteClosed = false;
    const rejectRemoteMessage = (): void => {
      remoteClosed = true;
      abort(active.controller, "Render bridge protocol violation");
    };
    const handleRemoteClose = (): void => {
      remoteClosed = true;
      abort(active.controller, "Render bridge closed");
    };

    try {
      const channel = this.#dependencies.createChannel();
      port1 = channel.port1;
      port2 = channel.port2;
      active.port = port1;
      port1.on("close", handleRemoteClose);
      port1.on("message", rejectRemoteMessage);

      const command = utilityCommandSchema.parse({
        correlation_id: event.request.correlation_id,
        request_id: event.request_id,
        schema_version: 1,
        task_id: event.task_id,
        timestamp: this.#dependencies.clock.now().toISOString(),
        type: "render.bridge",
      });
      this.#dependencies.supervisor.transferRenderPort(command, port2);
      transferred = true;
      port1.start();

      try {
        // The shared host issues and revokes a single scoped grant for this request.
        const result = await this.#dependencies.host.render(
          { request: event.request, grant_scope: event.grant_scope },
          active.controller.signal,
        );
        if (result.task_id !== event.task_id ||
            result.correlation_id !== event.request.correlation_id ||
            result.width !== event.request.expected_canvas.width ||
            result.height !== event.request.expected_canvas.height ||
            result.png.byteLength > event.request.max_png_bytes) {
          throw new Error("Render output scope mismatch");
        }
        if (active.controller.signal.aborted || remoteClosed) {
          return;
        }
        port1.postMessage(
          renderBridgeTerminalSchema.parse({
            request_id: event.request_id,
            result: copyRenderResult(result),
            schema_version: 1,
            type: "render.completed",
          }),
        );
      } catch (error) {
        if (!active.controller.signal.aborted && !remoteClosed) {
          postFailure(port1, event, error);
        }
      }
    } catch {
      if (transferred && !active.controller.signal.aborted && !remoteClosed) {
        postFailure(port1, event);
      }
    } finally {
      if (port1 !== undefined) {
        port1.off("message", rejectRemoteMessage);
        port1.off("close", handleRemoteClose);
      }
      active.port = undefined;
      closePort(port1);
      if (!transferred) {
        closePort(port2);
      }
    }
  }
}

function copyRenderResult(result: RenderResult): RenderResult {
  const png = new Uint8Array(result.png.byteLength);
  png.set(new Uint8Array(result.png));
  return {
    ...result,
    diagnostics: result.diagnostics.map((diagnostic) => ({ ...diagnostic })),
    ...(result.text_measurements === undefined ? {} : { text_measurements: structuredClone(result.text_measurements) }),
    png: png.buffer,
  };
}

function postFailure(
  port: MainBridgeMessagePort | undefined,
  event: Extract<UtilityEvent, { type: "render.requested" }>,
  error?: unknown,
): void {
  if (port === undefined) {
    return;
  }
  try {
    port.postMessage(
      renderBridgeTerminalSchema.parse({
        correlation_id: event.request.correlation_id,
        error: {
          code: "RENDER_FAILED",
          message: error instanceof Error && error.message === missingGlyphMessage
            ? missingGlyphMessage : "Template render failed",
        },
        request_id: event.request_id,
        schema_version: 1,
        task_id: event.task_id,
        type: "render.failed",
      }),
    );
  } catch {
    // Port closure is already a terminal outcome.
  }
}

function abort(controller: AbortController, message: string): void {
  if (!controller.signal.aborted) {
    controller.abort(new DOMException(message, "AbortError"));
  }
}

function closePort(port: MainBridgeMessagePort | undefined): void {
  if (port === undefined) {
    return;
  }
  try {
    port.close();
  } catch {
    // Closing is best-effort after grant revocation.
  }
}

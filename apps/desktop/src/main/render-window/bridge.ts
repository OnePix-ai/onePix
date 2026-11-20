import {
  renderBridgeTerminalSchema,
  utilityCommandSchema,
  utilityEventSchema,
  type RenderGrantScope as BridgeGrantScope,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";
import type { RenderRequest, RenderResult } from "@onepix/media";

import {
  type ActiveRenderGrant,
  type RenderGrantScope,
} from "../protocols/index.js";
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

interface MainBridgePool {
  render(
    request: RenderRequest,
    grant: ActiveRenderGrant,
    signal: AbortSignal,
  ): Promise<RenderResult>;
}

interface MainBridgeSupervisor {
  transferRenderPort(
    command: UtilityCommand,
    port: UtilityTransferPort,
  ): void;
}

interface MainBridgeRegistry {
  consume(
    token: string,
    expectedScope: RenderGrantScope,
  ): ActiveRenderGrant | undefined;
  issue(scope: RenderGrantScope, ttlMs: number): string;
  revoke(grant: ActiveRenderGrant): void;
}

export interface MainRenderBridgeDependencies {
  readonly clock: { now(): Date };
  readonly createChannel: () => {
    readonly port1: MainBridgeMessagePort;
    readonly port2: MainBridgeMessagePort;
  };
  readonly pool: MainBridgePool;
  readonly registry: MainBridgeRegistry;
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

  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    for (const active of this.#active.values()) {
      abort(active.controller, "Main render bridge disposed");
      closePort(active.port);
    }
  }

  async #run(
    event: Extract<UtilityEvent, { type: "render.requested" }>,
    active: ActiveBridge,
  ): Promise<void> {
    const scope = registryScope(event.grant_scope);
    let grant: ActiveRenderGrant | undefined;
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
      const token = this.#dependencies.registry.issue(
        scope,
        event.request.timeout_ms,
      );
      grant = this.#dependencies.registry.consume(token, scope);
      if (grant === undefined) {
        throw new Error("Render grant is unavailable");
      }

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
        const result = await this.#dependencies.pool.render(
          event.request,
          grant,
          active.controller.signal,
        );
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
      } catch {
        if (!active.controller.signal.aborted && !remoteClosed) {
          postFailure(port1, event);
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
      if (grant !== undefined) {
        this.#dependencies.registry.revoke(grant);
      }
      closePort(port1);
      if (!transferred) {
        closePort(port2);
      }
    }
  }
}

export function registryScope(scope: BridgeGrantScope): RenderGrantScope {
  const mapContent = (
    content: BridgeGrantScope["resources"][number],
  ) => Object.freeze({
    digest: content.digest,
    mediaType: content.media_type,
    size: content.size,
    target: content.target,
  });
  return Object.freeze({
    bundle: Object.freeze({ ...scope.bundle }),
    media: Object.freeze(scope.media.map(mapContent)),
    purpose: scope.purpose,
    resources: Object.freeze(scope.resources.map(mapContent)),
    taskId: scope.task_id,
  });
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
          message: "Template render failed",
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

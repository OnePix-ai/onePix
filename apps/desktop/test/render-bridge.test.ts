import {
  renderBridgeTerminalSchema,
  utilityEventSchema,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";
import {
  renderRequestSchema,
  renderResultSchema,
  type RenderRequest,
  type RenderResult,
} from "@onepix/media";
import { describe, expect, it, vi } from "vitest";

import {
  MainRenderBridge,
  type MainBridgeMessagePort,
  type MainRenderBridgeDependencies,
} from "../src/main/render-window/bridge.js";

const taskId = "task_01j00000000000000000000000";
const requestId = "render_01j00000000000000000000000";
const correlationId = "correlation_01j00000000000000000000000";
const digest = "a".repeat(64);

function request(): RenderRequest {
  return renderRequestSchema.parse({
    bundle: {
      digest,
      id: "onepix.320x180.test-card",
      version: "1.0.0",
    },
    correlation_id: correlationId,
    expected_canvas: { height: 180, width: 320 },
    max_png_bytes: 24 * 1024 * 1024,
    parameters: { title: "Bridge fixture" },
    purpose: "preview",
    request_id: requestId,
    resource_grants: {},
    schema_version: 1,
    task_id: taskId,
    timeout_ms: 15_000,
  });
}

function requestedEvent(): UtilityEvent {
  return utilityEventSchema.parse({
    grant_scope: {
      bundle: request().bundle,
      media: [],
      purpose: "preview",
      resources: [],
      task_id: taskId,
    },
    request: request(),
    request_id: requestId,
    schema_version: 1,
    task_id: taskId,
    timestamp: "2026-07-18T00:00:00.000Z",
    type: "render.requested",
  });
}

function result(): RenderResult {
  return renderResultSchema.parse({
    correlation_id: correlationId,
    diagnostics: [],
    has_alpha: true,
    height: 180,
    png: new Uint8Array([1, 2, 3]).buffer,
    png_sha256: "c".repeat(64),
    render_duration_ms: 12,
    schema_version: 1,
    task_id: taskId,
    width: 320,
  });
}

type Listener = (...args: unknown[]) => void;

class FakePort implements MainBridgeMessagePort {
  readonly listeners = new Map<string, Set<Listener>>();
  readonly messages: unknown[] = [];
  closeCalls = 0;
  closed = false;
  peer: FakePort | undefined;
  startCalls = 0;

  close(): void {
    this.closeCalls += 1;
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.emit("close");
    if (this.peer !== undefined && !this.peer.closed) {
      this.peer.closed = true;
      this.peer.emit("close");
    }
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      listener(...args);
    }
  }

  off(event: "close" | "message", listener: Listener): void {
    this.listeners.get(event)?.delete(listener);
  }

  on(event: "close" | "message", listener: Listener): void {
    const listeners = this.listeners.get(event) ?? new Set<Listener>();
    listeners.add(listener);
    this.listeners.set(event, listeners);
  }

  postMessage(message: unknown): void {
    if (this.closed || this.peer === undefined || this.peer.closed) {
      throw new Error("Port is closed");
    }
    const copy = structuredClone(message);
    this.peer.messages.push(copy);
    this.peer.emit("message", { data: copy });
  }

  start(): void {
    this.startCalls += 1;
  }
}

function channel() {
  const port1 = new FakePort();
  const port2 = new FakePort();
  port1.peer = port2;
  port2.peer = port1;
  return { port1, port2 };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

function harness(
  render: MainRenderBridgeDependencies["host"]["render"] = async () => result(),
) {
  const channels: Array<ReturnType<typeof channel>> = [];
  const transfers: Array<{ command: UtilityCommand; port: object }> = [];
  const close = vi.fn(async () => {});
  const bridge = new MainRenderBridge({
    clock: { now: () => new Date("2026-07-18T00:00:00.000Z") },
    createChannel: () => {
      const created = channel();
      channels.push(created);
      return created;
    },
    host: { render, close },
    supervisor: {
      transferRenderPort(command, port) {
        transfers.push({ command, port });
      },
    },
  });
  return { bridge, channels, close, transfers };
}

describe("MainRenderBridge", () => {
  it("transfers one port, delegates the exact grant scope, posts one copied completion, and closes", async () => {
    const firstResult = result();
    const render = vi.fn<MainRenderBridgeDependencies["host"]["render"]>(async () => firstResult);
    const { bridge, channels, transfers } = harness(render);

    await bridge.handle(requestedEvent());

    const event = requestedEvent();
    if (event.type !== "render.requested") throw Error("render request expected");
    expect(render).toHaveBeenCalledWith({ request: event.request, grant_scope: event.grant_scope }, expect.any(AbortSignal));
    expect(transfers).toHaveLength(1);
    expect(transfers[0]?.command).toMatchObject({
      correlation_id: correlationId,
      request_id: requestId,
      type: "render.bridge",
    });
    const terminal = renderBridgeTerminalSchema.parse(
      channels[0]?.port2.messages[0],
    );
    expect(terminal.type).toBe("render.completed");
    if (terminal.type === "render.completed") {
      expect(terminal.result).toMatchObject({
        correlation_id: correlationId,
        height: 180,
        task_id: taskId,
        width: 320,
      });
      expect(terminal.result.png).not.toBe(firstResult.png);
      expect(new Uint8Array(terminal.result.png)).toEqual(
        new Uint8Array(firstResult.png),
      );
    }
    expect(channels[0]?.port1.startCalls).toBe(1);
    expect(channels[0]?.port1.closed).toBe(true);
  });

  it("rejects a duplicate active request and ignores late pool settlement", async () => {
    const pending = deferred<RenderResult>();
    const { bridge, channels, transfers } = harness(() => pending.promise);
    const first = bridge.handle(requestedEvent());

    await expect(bridge.handle(requestedEvent())).rejects.toThrow(/duplicate/iu);
    expect(transfers).toHaveLength(1);
    pending.resolve(result());
    await first;
    expect(channels[0]?.port2.messages).toHaveLength(1);
  });

  it("aborts when Utility closes its port and emits no late terminal", async () => {
    let observedSignal: AbortSignal | undefined;
    const render = vi.fn<MainRenderBridgeDependencies["host"]["render"]>(
      async (_payload, signal) => {
        observedSignal = signal;
        return new Promise<RenderResult>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        });
      },
    );
    const { bridge, channels } = harness(render);
    const active = bridge.handle(requestedEvent());
    channels[0]?.port2.close();

    await active;

    expect(observedSignal?.aborted).toBe(true);
    expect(channels[0]?.port2.messages).toEqual([]);
  });

  it("aborts every active render on Main disposal", async () => {
    let observedSignal: AbortSignal | undefined;
    const { bridge, channels, close } = harness(async (_payload, signal) => {
      observedSignal = signal;
      return new Promise<RenderResult>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      });
    });
    const active = bridge.handle(requestedEvent());

    await bridge.dispose();
    await bridge.dispose();
    await active;
    expect(close).toHaveBeenCalledTimes(1);

    expect(observedSignal?.aborted).toBe(true);
    expect(channels[0]?.port2.messages).toEqual([]);
    await expect(bridge.handle(requestedEvent())).rejects.toThrow(/disposed/iu);
  });

  it.each([
    ["Missing glyph in the selected fonts. Choose another font or change the text.", "Missing glyph in the selected fonts. Choose another font or change the text."],
    ["Missing glyph in the selected fonts. SECRET", "Template render failed"],
  ])("only discloses an exact safe missing-glyph diagnostic for %s", async (message, expected) => {
    const { bridge, channels } = harness(async () => { throw new TypeError(message); });
    await bridge.handle(requestedEvent());
    expect(channels[0]?.port2.messages[0]).toMatchObject({
      type: "render.failed", error: { code: "RENDER_FAILED", message: expected },
    });
  });

  it("rejects a native response bound to another request without posting its pixels", async () => {
    const { bridge, channels } = harness(async () => ({
      ...result(), task_id: "task_01j11111111111111111111111",
    }));
    await bridge.handle(requestedEvent());
    const messages = channels[0]?.port2.messages;
    expect(messages).toHaveLength(1);
    expect(messages?.[0]).toMatchObject({ type: "render.failed", task_id: taskId });
    expect(messages?.[0]).not.toHaveProperty("result");
  });

  it("closes both locally-owned ports when transfer fails", async () => {
    const created = channel();
    const bridge = new MainRenderBridge({
      clock: { now: () => new Date("2026-07-18T00:00:00.000Z") },
      createChannel: () => created,
      host: { render: async () => result(), close: async () => {} },
      supervisor: {
        transferRenderPort() {
          throw new Error("transfer failed");
        },
      },
    });

    await bridge.handle(requestedEvent());

    expect(created.port1.closed).toBe(true);
    expect(created.port2.closed).toBe(true);
  });
});

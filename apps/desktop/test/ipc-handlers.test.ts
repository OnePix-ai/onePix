import {
  ipcChannels,
  ipcContract,
  utilityCommandSchema,
  type UtilityCommand,
} from "@onepix/contracts";
import { describe, expect, it } from "vitest";

import {
  registerIpcHandlers,
  type IpcHandler,
  type IpcHandlerDependencies,
  type IpcMainAdapter,
  type IpcSender,
  type SenderLifecycleAdapter,
} from "../src/main/ipc-handlers.js";
import type { CurrentFrameResolver, ResolvedFrame } from "../src/main/sender-policy.js";

class FakeFrame implements ResolvedFrame {
  detached = false;
  destroyed = false;
  origin = "onepix://app";
  parent: ResolvedFrame | null = null;
  processId = 42;
  routingId = 7;
  top: ResolvedFrame | null = this;
  url = "onepix://app/index.html";

  isDestroyed(): boolean {
    return this.destroyed;
  }
}

class FakeSender implements IpcSender {
  readonly sent: Array<{ channel: string; value: unknown }> = [];

  send(channel: string, value: unknown): void {
    this.sent.push({ channel, value });
  }
}

class FakeSenderLifecycle implements SenderLifecycleAdapter {
  readonly destroyed = new Set<IpcSender>();
  readonly destroyListeners = new Map<IpcSender, Set<() => void>>();
  readonly navigationListeners = new Map<IpcSender, Set<() => void>>();
  onDispose: (() => void) | undefined;
  invalidateDuringDestroyedRegistration = false;

  emitDestroyed(sender: IpcSender): void {
    this.destroyed.add(sender);
    for (const listener of [...(this.destroyListeners.get(sender) ?? [])]) {
      listener();
    }
  }

  emitNavigation(sender: IpcSender): void {
    for (const listener of [...(this.navigationListeners.get(sender) ?? [])]) {
      listener();
    }
  }

  isDestroyed(sender: IpcSender): boolean {
    return this.destroyed.has(sender);
  }

  onDestroyed(sender: IpcSender, listener: () => void): () => void {
    const dispose = this.add(this.destroyListeners, sender, listener);
    if (this.invalidateDuringDestroyedRegistration) {
      listener();
    }
    return dispose;
  }

  onNavigated(sender: IpcSender, listener: () => void): () => void {
    return this.add(this.navigationListeners, sender, listener);
  }

  listenerCount(sender: IpcSender): number {
    return (
      (this.destroyListeners.get(sender)?.size ?? 0) +
      (this.navigationListeners.get(sender)?.size ?? 0)
    );
  }

  private add(
    map: Map<IpcSender, Set<() => void>>,
    sender: IpcSender,
    listener: () => void,
  ): () => void {
    const listeners = map.get(sender) ?? new Set<() => void>();
    listeners.add(listener);
    map.set(sender, listeners);
    return () => {
      listeners.delete(listener);
      this.onDispose?.();
    };
  }
}

class FakeIpcMain implements IpcMainAdapter {
  readonly handlers = new Map<string, IpcHandler>();
  failExchangeAt: string | undefined;
  throwReleaseAt: string | undefined;

  exchangeHandler(
    channel: string,
    expected: IpcHandler | undefined,
    replacement: IpcHandler | undefined,
  ): boolean {
    if (replacement === undefined && channel === this.throwReleaseAt) {
      this.throwReleaseAt = undefined;
      throw new Error("release failed");
    }
    if (replacement !== undefined && channel === this.failExchangeAt) {
      return false;
    }
    if (this.handlers.get(channel) !== expected) {
      return false;
    }
    if (replacement === undefined) {
      this.handlers.delete(channel);
    } else {
      this.handlers.set(channel, replacement);
    }
    return true;
  }
}

class FakeUtility {
  readonly commands: UtilityCommand[] = [];
  readonly listeners = new Set<(event: unknown) => void>();
  emitOnUnsubscribe: unknown;
  subscribeCalls = 0;

  emit(value: unknown): void {
    for (const listener of [...this.listeners]) {
      listener(value);
    }
  }

  request(command: UtilityCommand): void {
    this.commands.push(command);
  }

  subscribe(listener: (event: unknown) => void): () => void {
    this.subscribeCalls += 1;
    this.listeners.add(listener);
    return () => {
      if (this.emitOnUnsubscribe !== undefined) {
        listener(this.emitOnUnsubscribe);
      }
      this.listeners.delete(listener);
    };
  }
}

const validTaskEvent = {
  event: { event_type: "progress", progress: 0.5 },
  request_id: "request_1",
  schema_version: 1 as const,
  task_id: "task_1",
  timestamp: "2026-07-12T00:00:00.000Z",
  type: "task.event" as const,
};

function createHarness(options: { ready?: boolean } = {}) {
  const frame = new FakeFrame();
  const sender = new FakeSender();
  const senderLifecycle = new FakeSenderLifecycle();
  const utility = new FakeUtility();
  const ipcMain = new FakeIpcMain();
  const effects = { dialog: 0, settingsGet: 0, settingsUpdate: 0 };
  const resolver: CurrentFrameResolver = {
    fromId: (processId, routingId) =>
      processId === frame.processId && routingId === frame.routingId ? frame : undefined,
  };
  const dependencies: IpcHandlerDependencies = {
    appOrigin: "onepix://app",
    clock: { now: () => new Date("2026-07-12T00:00:00.000Z") },
    dialogService: {
      selectFiles: async () => {
        effects.dialog += 1;
        return ["/media/clip.mov"];
      },
    },
    frameResolver: resolver,
    ipcMain,
    nextRequestId: () => "request_1",
    nextTaskId: () => "task_1",
    senderLifecycle,
    settingsService: {
      get: async () => {
        effects.settingsGet += 1;
        return { theme: "dark" };
      },
      update: async (settings: unknown) => {
        effects.settingsUpdate += 1;
        return settings;
      },
    },
    utility,
    utilityHealth: { isReady: () => options.ready ?? false },
  };

  return {
    dependencies,
    effects,
    event: { sender, senderFrame: frame },
    frame,
    ipcMain,
    sender,
    senderLifecycle,
    utility,
  };
}

function handlerFor(harness: ReturnType<typeof createHarness>, channel: string): IpcHandler {
  const handler = harness.ipcMain.handlers.get(channel);
  if (handler === undefined) {
    throw new Error(`handler missing: ${channel}`);
  }
  return handler;
}

describe("registerIpcHandlers", () => {
  it("derives routes from ipcContract and disposes only handlers it owns", () => {
    const harness = createHarness();
    const registration = registerIpcHandlers(harness.dependencies);
    const owned = new Map(harness.ipcMain.handlers);

    expect([...owned.keys()].sort()).toEqual(Object.keys(ipcContract).sort());
    registration.dispose();
    registration.dispose();
    expect(harness.ipcMain.handlers).toEqual(new Map());

    const foreign = async () => ({ ok: true, value: {} });
    harness.ipcMain.handlers.set(ipcChannels.healthGet, foreign);
    expect(() => registerIpcHandlers(harness.dependencies)).toThrow("IPC handler registration failed");
    expect(harness.ipcMain.handlers.get(ipcChannels.healthGet)).toBe(foreign);
    expect(harness.ipcMain.handlers.size).toBe(1);
  });

  it("keeps the active registration when replacement fails without duplicate Utility ingress", async () => {
    const harness = createHarness();
    registerIpcHandlers(harness.dependencies);
    const original = new Map(harness.ipcMain.handlers);
    harness.ipcMain.failExchangeAt = ipcChannels.taskStart;

    expect(() => registerIpcHandlers(harness.dependencies)).toThrow("IPC handler registration failed");
    expect(harness.ipcMain.handlers).toEqual(original);
    expect(harness.utility.listeners.size).toBe(1);
    expect(await handlerFor(harness, ipcChannels.healthGet)(harness.event, {})).toEqual({
      ok: true,
      value: {},
    });
  });

  it("makes replaced and disposed captured handlers unavailable before side effects", async () => {
    const harness = createHarness();
    const first = registerIpcHandlers(harness.dependencies);
    const stale = handlerFor(harness, ipcChannels.settingsGet);
    const second = registerIpcHandlers(harness.dependencies);

    expect(await stale(harness.event, {})).toEqual({
      error: { code: "M1_IPC_UNAVAILABLE", message: "Service unavailable" },
      ok: false,
    });
    expect(harness.effects.settingsGet).toBe(0);
    first.dispose();
    expect(await handlerFor(harness, ipcChannels.settingsGet)(harness.event, {})).toEqual({
      ok: true,
      value: { settings: { theme: "dark" } },
    });

    const captured = handlerFor(harness, ipcChannels.settingsGet);
    second.dispose();
    expect(await captured(harness.event, {})).toEqual({
      error: { code: "M1_IPC_UNAVAILABLE", message: "Service unavailable" },
      ok: false,
    });
    expect(harness.effects.settingsGet).toBe(1);
  });

  it("retains owned route cleanup after an adapter release failure", async () => {
    const harness = createHarness();
    const registration = registerIpcHandlers(harness.dependencies);
    const captured = handlerFor(harness, ipcChannels.settingsGet);
    harness.ipcMain.throwReleaseAt = ipcChannels.settingsGet;

    registration.dispose();
    expect(harness.ipcMain.handlers.get(ipcChannels.settingsGet)).toBe(captured);
    expect(await captured(harness.event, {})).toMatchObject({
      error: { code: "M1_IPC_UNAVAILABLE" },
      ok: false,
    });

    registration.dispose();
    expect(harness.ipcMain.handlers.has(ipcChannels.settingsGet)).toBe(false);
  });

  it("gates sender, request, and Utility health before service or Utility side effects", async () => {
    const harness = createHarness();
    registerIpcHandlers(harness.dependencies);

    const dialog = handlerFor(harness, ipcChannels.dialogSelectFiles);
    expect(await dialog({ sender: harness.sender, senderFrame: {} }, {})).toMatchObject({
      error: { code: "M1_IPC_UNTRUSTED_SENDER" },
      ok: false,
    });
    expect(harness.effects.dialog).toBe(0);
    const hostileEvent = Object.defineProperty(
      { sender: harness.sender },
      "senderFrame",
      {
        get() {
          throw new Error("hostile sender frame getter");
        },
      },
    );
    await expect(dialog(hostileEvent, {})).resolves.toMatchObject({
      error: { code: "M1_IPC_UNTRUSTED_SENDER" },
      ok: false,
    });
    expect(harness.effects.dialog).toBe(0);

    const settings = handlerFor(harness, ipcChannels.settingsUpdate);
    expect(await settings(harness.event, { settings: {}, unexpected: "secret" })).toMatchObject({
      error: { code: "M1_IPC_INVALID_REQUEST" },
      ok: false,
    });
    expect(harness.effects.settingsUpdate).toBe(0);

    const start = handlerFor(harness, ipcChannels.taskStart);
    expect(await start(harness.event, { input: {}, schema_version: 1 })).toEqual({
      error: { code: "M1_UTILITY_NOT_READY", message: "Service unavailable" },
      ok: false,
    });
    expect(harness.utility.commands).toEqual([]);
  });

  it("validates constructed Utility commands before the request side effect", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    const start = handlerFor(harness, ipcChannels.taskStart);

    expect(await start(harness.event, { input: { source: "clip.mov" }, schema_version: 1 }))
      .toEqual({ ok: true, value: { task_id: "task_1" } });
    expect(harness.utility.commands).toHaveLength(1);
    expect(utilityCommandSchema.safeParse(harness.utility.commands[0]).success).toBe(true);

    const invalid = createHarness({ ready: true });
    invalid.dependencies.nextTaskId = () => "INVALID TASK";
    registerIpcHandlers(invalid.dependencies);
    expect(
      await handlerFor(invalid, ipcChannels.taskStart)(invalid.event, {
        input: {},
        schema_version: 1,
      }),
    ).toEqual({
      error: { code: "M1_IPC_INVALID_COMMAND", message: "Request failed" },
      ok: false,
    });
    expect(invalid.utility.commands).toEqual([]);
  });

  it("validates success responses and sanitizes service failures", async () => {
    const harness = createHarness();
    harness.dependencies.settingsService.get = async () => ({ unsupported: new Date() });
    harness.dependencies.settingsService.update = async () => {
      throw new Error("/private/settings provider-secret");
    };
    registerIpcHandlers(harness.dependencies);

    expect(await handlerFor(harness, ipcChannels.settingsGet)(harness.event, {})).toEqual({
      error: { code: "M1_IPC_INVALID_RESPONSE", message: "Request failed" },
      ok: false,
    });
    const failureResponse = await handlerFor(harness, ipcChannels.settingsUpdate)(
      harness.event,
      { settings: { theme: "dark" } },
    );
    expect(failureResponse).toEqual({
      error: { code: "M1_IPC_INTERNAL", message: "Request failed" },
      ok: false,
    });
    expect(JSON.stringify(failureResponse)).not.toMatch(/private|provider-secret/);
  });

  it("uses one contained Utility ingress and only parsed event data", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, { task_id: "task_1" });

    expect(harness.utility.subscribeCalls).toBe(1);
    expect(() =>
      harness.utility.emit(
        Object.defineProperty({}, "type", {
          get() {
            throw new Error("hostile event getter");
          },
        }),
      ),
    ).not.toThrow();
    harness.utility.emit({ ...validTaskEvent, unexpected: "secret" });
    expect(harness.sender.sent).toEqual([]);

    harness.utility.emit(validTaskEvent);
    expect(harness.sender.sent).toEqual([
      {
        channel: ipcChannels.taskSubscribe,
        value: { event: validTaskEvent.event, task_id: "task_1" },
      },
    ]);
  });

  it("deduplicates sender-frame-task entries and removes them on navigation or destruction", async () => {
    const harness = createHarness({ ready: true });
    const registration = registerIpcHandlers(harness.dependencies);
    const subscribe = handlerFor(harness, ipcChannels.taskSubscribe);

    await subscribe(harness.event, { task_id: "task_1" });
    await subscribe(harness.event, { task_id: "task_1" });
    expect(harness.senderLifecycle.listenerCount(harness.sender)).toBe(2);
    harness.utility.emit(validTaskEvent);
    expect(harness.sender.sent).toHaveLength(1);

    harness.senderLifecycle.emitNavigation(harness.sender);
    expect(harness.senderLifecycle.listenerCount(harness.sender)).toBe(0);
    harness.utility.emit(validTaskEvent);
    expect(harness.sender.sent).toHaveLength(1);

    await subscribe(harness.event, { task_id: "task_1" });
    harness.senderLifecycle.emitDestroyed(harness.sender);
    harness.utility.emit(validTaskEvent);
    expect(harness.sender.sent).toHaveLength(1);

    registration.dispose();
    expect(harness.utility.listeners.size).toBe(0);
  });

  it("rolls back lifecycle listeners when invalidated during watcher installation", async () => {
    const harness = createHarness({ ready: true });
    harness.senderLifecycle.invalidateDuringDestroyedRegistration = true;
    registerIpcHandlers(harness.dependencies);

    expect(
      await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
        task_id: "task_1",
      }),
    ).toMatchObject({
      error: { code: "M1_IPC_UNAVAILABLE" },
      ok: false,
    });
    expect(harness.senderLifecycle.listenerCount(harness.sender)).toBe(0);
    harness.utility.emit(validTaskEvent);
    expect(harness.sender.sent).toEqual([]);
  });

  it("invalidates callbacks before lifecycle and Utility unsubscribe cleanup", async () => {
    const harness = createHarness({ ready: true });
    const registration = registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, { task_id: "task_1" });
    harness.senderLifecycle.onDispose = () => harness.utility.emit(validTaskEvent);
    harness.utility.emitOnUnsubscribe = validTaskEvent;

    registration.dispose();

    expect(harness.sender.sent).toEqual([]);
    expect(harness.senderLifecycle.listenerCount(harness.sender)).toBe(0);
    expect(harness.utility.listeners.size).toBe(0);
  });
});

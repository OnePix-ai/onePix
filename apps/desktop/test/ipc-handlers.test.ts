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
  frameToken = "frame-token-1";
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
  readonly destroyProbes: Array<boolean | Error> = [];
  readonly destroyed = new Set<IpcSender>();
  readonly destroyListeners = new Map<IpcSender, Set<() => void>>();
  readonly navigationListeners = new Map<IpcSender, Set<() => void>>();
  onDispose: (() => void) | undefined;
  invalidateDuringDestroyedRegistration = false;
  disposeAttempts = 0;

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
    const probe = this.destroyProbes.shift();
    if (probe instanceof Error) {
      throw probe;
    }
    if (probe !== undefined) {
      return probe;
    }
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
      this.disposeAttempts += 1;
      listeners.delete(listener);
      this.onDispose?.();
    };
  }
}

class FakeIpcMain implements IpcMainAdapter {
  readonly handlers = new Map<string, IpcHandler>();
  failExchangeAt: string | undefined;
  forwardThrowAt: string | undefined;
  releaseFailures = new Map<string, number>();
  rollbackFailure:
    | { channel: string; remaining: number; target: IpcHandler | undefined }
    | undefined;

  exchangeHandler(
    channel: string,
    expected: IpcHandler | undefined,
    replacement: IpcHandler | undefined,
  ): boolean {
    if (
      this.rollbackFailure !== undefined &&
      channel === this.rollbackFailure.channel &&
      replacement === this.rollbackFailure.target &&
      this.rollbackFailure.remaining > 0
    ) {
      this.rollbackFailure.remaining -= 1;
      throw new Error("rollback failed");
    }
    const releaseFailures = this.releaseFailures.get(channel) ?? 0;
    if (replacement === undefined && releaseFailures > 0) {
      this.releaseFailures.set(channel, releaseFailures - 1);
      throw new Error("release failed");
    }
    if (replacement !== undefined && channel === this.forwardThrowAt) {
      throw new Error("forward exchange failed");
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
  failUnsubscribe = false;
  subscribeCalls = 0;
  unsubscribeAttempts = 0;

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
      this.unsubscribeAttempts += 1;
      if (this.failUnsubscribe) {
        throw new Error("unsubscribe failed");
      }
      if (this.emitOnUnsubscribe !== undefined) {
        listener(this.emitOnUnsubscribe);
      }
      this.listeners.delete(listener);
    };
  }
}

const PIPELINE_REQUEST = {
  input: { files: ["/media/clip.mov"] },
  pipeline_id: "asset-based",
  pipeline_version: "1.0.0",
  schema_version: 1 as const,
};

const projectedTaskEvent = {
  action: "Pipeline completed",
  event_type: "completed",
  progress: 1,
};

const validTaskEvent = {
  event: {
    event: {
      output: { artifact: "done" },
      schema_version: 1 as const,
      sequence: 8,
      timestamp: "2026-07-12T00:00:00.000Z",
      type: "pipeline.completed" as const,
    },
    journal_sequence: 10,
    kind: "pipeline" as const,
    schema_version: 1 as const,
    task_id: "task_1",
  },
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
    resolveCurrent: (eventFrame) => (eventFrame === frame ? frame : undefined),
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
  it("reports Main-only subscription ownership across sender navigation", async () => {
    const harness = createHarness({ ready: true });
    const registration = registerIpcHandlers(harness.dependencies);

    expect(registration.debugSnapshot()).toEqual({
      activeSenders: 0,
      activeTaskSubscriptions: 0,
    });
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
      task_id: "task_1",
    });
    expect(registration.debugSnapshot()).toEqual({
      activeSenders: 1,
      activeTaskSubscriptions: 1,
    });

    harness.senderLifecycle.emitNavigation(harness.sender);
    expect(registration.debugSnapshot()).toEqual({
      activeSenders: 0,
      activeTaskSubscriptions: 0,
    });
  });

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
    const harness = createHarness({ ready: true });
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

  it("treats a forward exchange throw as no mutation and rolls back only prior swaps", () => {
    const harness = createHarness();
    harness.ipcMain.forwardThrowAt = ipcChannels.healthGet;

    expect(() => registerIpcHandlers(harness.dependencies)).toThrow(
      "IPC handler registration failed",
    );
    expect(harness.ipcMain.handlers).toEqual(new Map());
    expect(harness.utility.listeners.size).toBe(0);
  });

  it("retains failed rollback ownership and blocks registration until recovery", () => {
    const harness = createHarness();
    registerIpcHandlers(harness.dependencies);
    const original = new Map(harness.ipcMain.handlers);
    harness.ipcMain.failExchangeAt = ipcChannels.taskStart;
    harness.ipcMain.rollbackFailure = {
      channel: ipcChannels.settingsGet,
      remaining: 2,
      target: original.get(ipcChannels.settingsGet),
    };

    expect(() => registerIpcHandlers(harness.dependencies)).toThrow(
      "IPC handler registration failed",
    );
    const subscribeCalls = harness.utility.subscribeCalls;
    harness.ipcMain.failExchangeAt = undefined;
    expect(() => registerIpcHandlers(harness.dependencies)).toThrow("IPC cleanup pending");
    expect(harness.utility.subscribeCalls).toBe(subscribeCalls);

    harness.ipcMain.rollbackFailure.remaining = 0;
    expect(() => registerIpcHandlers(harness.dependencies)).not.toThrow();
    expect(harness.utility.listeners.size).toBe(1);
  });

  it("retains failed-install Utility unsubscribe work in the adapter barrier", () => {
    const harness = createHarness();
    registerIpcHandlers(harness.dependencies);
    harness.ipcMain.failExchangeAt = ipcChannels.taskStart;
    harness.utility.failUnsubscribe = true;

    expect(() => registerIpcHandlers(harness.dependencies)).toThrow(
      "IPC handler registration failed",
    );
    const subscribeCalls = harness.utility.subscribeCalls;
    harness.ipcMain.failExchangeAt = undefined;
    expect(() => registerIpcHandlers(harness.dependencies)).toThrow("IPC cleanup pending");
    expect(harness.utility.subscribeCalls).toBe(subscribeCalls);

    harness.utility.failUnsubscribe = false;
    expect(() => registerIpcHandlers(harness.dependencies)).not.toThrow();
    expect(harness.utility.listeners.size).toBe(1);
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

  it("retains successful-disposal route and unsubscribe cleanup in the adapter barrier", async () => {
    const harness = createHarness();
    const registration = registerIpcHandlers(harness.dependencies);
    const captured = handlerFor(harness, ipcChannels.settingsGet);
    harness.ipcMain.releaseFailures.set(ipcChannels.settingsGet, 2);
    harness.utility.failUnsubscribe = true;

    registration.dispose();
    expect(harness.ipcMain.handlers.get(ipcChannels.settingsGet)).toBe(captured);
    expect(await captured(harness.event, {})).toMatchObject({
      error: { code: "M1_IPC_UNAVAILABLE" },
      ok: false,
    });

    const subscribeCalls = harness.utility.subscribeCalls;
    expect(() => registerIpcHandlers(harness.dependencies)).toThrow("IPC cleanup pending");
    expect(harness.utility.subscribeCalls).toBe(subscribeCalls);
    expect(harness.ipcMain.handlers.get(ipcChannels.settingsGet)).toBe(captured);

    harness.utility.failUnsubscribe = false;
    harness.ipcMain.releaseFailures.set(ipcChannels.settingsGet, 0);
    expect(() => registerIpcHandlers(harness.dependencies)).not.toThrow();
    expect(harness.ipcMain.handlers.get(ipcChannels.settingsGet)).not.toBe(captured);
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
    expect(await start(harness.event, { input: PIPELINE_REQUEST, schema_version: 1 })).toEqual({
      error: { code: "M1_UTILITY_NOT_READY", message: "Service unavailable" },
      ok: false,
    });
    expect(harness.utility.commands).toEqual([]);

    expect(await handlerFor(harness, ipcChannels.healthGet)(harness.event, {})).toEqual({
      error: { code: "M1_UTILITY_NOT_READY", message: "Service unavailable" },
      ok: false,
    });
  });

  it("validates constructed Utility commands before the request side effect", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    const start = handlerFor(harness, ipcChannels.taskStart);

    expect(await start(harness.event, { input: PIPELINE_REQUEST, schema_version: 1 }))
      .toEqual({ ok: true, value: { task_id: "task_1" } });
    expect(harness.utility.commands).toHaveLength(1);
    expect(utilityCommandSchema.safeParse(harness.utility.commands[0]).success).toBe(true);
    expect(harness.utility.commands[0]).toMatchObject({ input: PIPELINE_REQUEST });

    expect(await start(harness.event, {
      input: { input: PIPELINE_REQUEST, schema_version: 1 },
      schema_version: 1,
    })).toMatchObject({ error: { code: "M1_IPC_INVALID_REQUEST" }, ok: false });
    expect(harness.utility.commands).toHaveLength(1);

    const invalid = createHarness({ ready: true });
    invalid.dependencies.nextTaskId = () => "INVALID TASK";
    registerIpcHandlers(invalid.dependencies);
    expect(
      await handlerFor(invalid, ipcChannels.taskStart)(invalid.event, {
        input: PIPELINE_REQUEST,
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

  it("never returns provider secrets from settings handlers", async () => {
    const harness = createHarness();
    harness.dependencies.settingsService.get = async () => ({
      api_key: "get-api-secret",
      api_key_configured: true,
      nested: {
        label: "ordinary",
        refresh_token: "get-refresh-secret",
      },
      provider_url: "https://api.onepix.invalid",
    });
    harness.dependencies.settingsService.update = async () => ({
      Authorization: "Bearer update-secret",
      api_key: "update-api-secret",
      api_key_configured: true,
      provider_url: "https://updated.onepix.invalid",
    });
    registerIpcHandlers(harness.dependencies);

    const loaded = await handlerFor(harness, ipcChannels.settingsGet)(harness.event, {});
    const updated = await handlerFor(harness, ipcChannels.settingsUpdate)(
      harness.event,
      { settings: { api_key: "submitted-secret" } },
    );

    expect(loaded).toEqual({
      ok: true,
      value: {
        settings: {
          api_key_configured: true,
          nested: { label: "ordinary" },
          provider_url: "https://api.onepix.invalid",
        },
      },
    });
    expect(updated).toEqual({
      ok: true,
      value: {
        settings: {
          api_key_configured: true,
          provider_url: "https://updated.onepix.invalid",
        },
      },
    });
    expect(JSON.stringify({ loaded, updated })).not.toMatch(
      /get-api-secret|get-refresh-secret|update-secret|update-api-secret|submitted-secret/,
    );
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
        value: { event: projectedTaskEvent, task_id: "task_1" },
      },
    ]);
  });

  it("buffers a fast terminal event from task.start until the Renderer subscribes", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);

    await expect(handlerFor(harness, ipcChannels.taskStart)(harness.event, {
      input: PIPELINE_REQUEST,
      schema_version: 1,
    })).resolves.toEqual({ ok: true, value: { task_id: "task_1" } });
    harness.utility.emit(validTaskEvent);
    expect(harness.sender.sent).toEqual([]);

    await expect(handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
      task_id: "task_1",
    })).resolves.toEqual({ ok: true, value: { task_id: "task_1" } });
    expect(harness.sender.sent).toEqual([{
      channel: ipcChannels.taskSubscribe,
      value: { event: projectedTaskEvent, task_id: "task_1" },
    }]);
  });

  it("maps a strict Utility interruption into the existing task event contract", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
      task_id: "task_1",
    });

    harness.utility.emit({
      request_id: "request_1",
      schema_version: 1,
      task_id: "task_1",
      timestamp: "2026-07-12T00:00:00.000Z",
      type: "task.interrupted",
    });

    expect(harness.sender.sent).toEqual([
      {
        channel: ipcChannels.taskSubscribe,
        value: {
          event: {
            action: "Utility restarting",
            event_type: "interrupted",
            progress: 0,
          },
          task_id: "task_1",
        },
      },
    ]);
  });

  it("maps a sanitized Utility task failure into the existing task event contract", async () => {
    const harness = createHarness({ ready: true });
    registerIpcHandlers(harness.dependencies);
    await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
      task_id: "task_1",
    });

    harness.utility.emit({
      error: { code: "WORKFLOW_FAILED", message: "Task execution failed", retryable: false },
      request_id: "request_1",
      schema_version: 1,
      task_id: "task_1",
      timestamp: "2026-07-12T00:00:00.000Z",
      type: "task.failed",
    });

    expect(harness.sender.sent).toEqual([{
      channel: ipcChannels.taskSubscribe,
      value: {
        event: { action: "Task failed", event_type: "failed", progress: 0 },
        task_id: "task_1",
      },
    }]);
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

  it("contains a throwing final destruction probe and reclaims both unpublished watchers", async () => {
    const harness = createHarness({ ready: true });
    harness.senderLifecycle.destroyProbes.push(false, new Error("final probe failed"));
    registerIpcHandlers(harness.dependencies);

    expect(
      await handlerFor(harness, ipcChannels.taskSubscribe)(harness.event, {
        task_id: "task_1",
      }),
    ).toEqual({
      error: { code: "M1_IPC_UNAVAILABLE", message: "Service unavailable" },
      ok: false,
    });
    expect(harness.senderLifecycle.disposeAttempts).toBe(2);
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

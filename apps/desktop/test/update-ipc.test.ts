import { describe, expect, it, vi } from "vitest";

import {
  ipcChannels,
  type UpdateStatusV1,
} from "@onepix/contracts";

import {
  registerIpcHandlers,
  type IpcHandler,
  type IpcHandlerDependencies,
  type IpcMainAdapter,
  type IpcSender,
  type SenderLifecycleAdapter,
} from "../src/main/ipc-handlers.js";
import type {
  CurrentFrameResolver,
  ResolvedFrame,
} from "../src/main/sender-policy.js";

const IDLE: UpdateStatusV1 = {
  current_version: "0.1.0",
  schema_version: 1,
  state: "idle",
};

class FakeFrame implements ResolvedFrame {
  detached = false;
  destroyed = false;
  frameToken = "update-frame";
  origin = "onepix://app";
  parent: ResolvedFrame | null = null;
  processId = 31;
  routingId = 41;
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

class FakeIpcMain implements IpcMainAdapter {
  readonly handlers = new Map<string, IpcHandler>();

  exchangeHandler(
    channel: string,
    expected: IpcHandler | undefined,
    replacement: IpcHandler | undefined,
  ): boolean {
    if (this.handlers.get(channel) !== expected) return false;
    if (replacement === undefined) this.handlers.delete(channel);
    else this.handlers.set(channel, replacement);
    return true;
  }
}

class FakeSenderLifecycle implements SenderLifecycleAdapter {
  readonly destroyed = new Map<IpcSender, Set<() => void>>();
  readonly navigated = new Map<IpcSender, Set<() => void>>();

  emitNavigation(sender: IpcSender): void {
    for (const listener of [...(this.navigated.get(sender) ?? [])]) listener();
  }

  isDestroyed(): boolean {
    return false;
  }

  onDestroyed(sender: IpcSender, listener: () => void): () => void {
    return this.#add(this.destroyed, sender, listener);
  }

  onNavigated(sender: IpcSender, listener: () => void): () => void {
    return this.#add(this.navigated, sender, listener);
  }

  #add(
    map: Map<IpcSender, Set<() => void>>,
    sender: IpcSender,
    listener: () => void,
  ): () => void {
    const listeners = map.get(sender) ?? new Set();
    listeners.add(listener);
    map.set(sender, listeners);
    return () => listeners.delete(listener);
  }
}

class FakeUpdates {
  readonly calls: string[] = [];
  readonly listeners = new Set<(status: UpdateStatusV1) => void>();

  check = vi.fn(async () => {
    this.calls.push("check");
    return IDLE;
  });

  dismissReminder = vi.fn((): UpdateStatusV1 => {
    this.calls.push("dismissReminder");
    return IDLE;
  });

  download = vi.fn(async () => {
    this.calls.push("download");
    return IDLE;
  });

  get = vi.fn(() => {
    this.calls.push("get");
    return IDLE;
  });

  restartAndInstall = vi.fn(async () => {
    this.calls.push("restartAndInstall");
    return IDLE;
  });

  emit(status: UpdateStatusV1): void {
    for (const listener of [...this.listeners]) listener(status);
  }

  subscribe(listener: (status: UpdateStatusV1) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

function harness() {
  const frame = new FakeFrame();
  const sender = new FakeSender();
  const ipcMain = new FakeIpcMain();
  const senderLifecycle = new FakeSenderLifecycle();
  const updates = new FakeUpdates();
  const frameResolver: CurrentFrameResolver = {
    resolveCurrent: (candidate) => candidate === frame ? frame : undefined,
  };
  const utilityListeners = new Set<(event: unknown) => void>();
  const dependencies = {
    appOrigin: "onepix://app",
    frameResolver,
    ipcMain,
    senderLifecycle,
    updates,
    utility: {
      request: () => undefined,
      subscribe(listener: (event: unknown) => void) {
        utilityListeners.add(listener);
        return () => utilityListeners.delete(listener);
      },
    },
    utilityHealth: { isReady: () => true },
  } as unknown as IpcHandlerDependencies;
  return {
    dependencies,
    event: { sender, senderFrame: frame },
    frame,
    ipcMain,
    sender,
    senderLifecycle,
    updates,
    utilityListeners,
  };
}

function handlerFor(value: ReturnType<typeof harness>, channel: string): IpcHandler {
  const handler = value.ipcMain.handlers.get(channel);
  if (handler === undefined) throw new Error(`Missing handler: ${channel}`);
  return handler;
}

const methods = [
  [ipcChannels.updatesGet, "get"],
  [ipcChannels.updatesCheck, "check"],
  [ipcChannels.updatesDismissReminder, "dismissReminder"],
  [ipcChannels.updatesDownload, "download"],
  [ipcChannels.updatesRestartAndInstall, "restartAndInstall"],
] as const;

describe("update IPC", () => {
  it("registers five update invokes and one status ingress", () => {
    const value = harness();
    const registration = registerIpcHandlers(value.dependencies);

    for (const [channel] of methods) expect(value.ipcMain.handlers.has(channel)).toBe(true);
    expect(value.ipcMain.handlers.has(ipcChannels.updatesStatus)).toBe(false);
    expect(value.updates.listeners.size).toBe(1);

    registration.dispose();
    expect(value.updates.listeners.size).toBe(0);
    expect(value.utilityListeners.size).toBe(0);
    for (const [channel] of methods) expect(value.ipcMain.handlers.has(channel)).toBe(false);
  });

  it("parses each method response and delivers statuses once to its trusted sender", async () => {
    const value = harness();
    registerIpcHandlers(value.dependencies);

    for (const [channel, method] of methods) {
      await expect(handlerFor(value, channel)(value.event, {})).resolves.toEqual({
        ok: true,
        value: IDLE,
      });
      expect(value.updates.calls.at(-1)).toBe(method);
    }
    value.updates.emit({
      current_version: "0.1.0",
      schema_version: 1,
      state: "checking",
    });
    expect(value.sender.sent).toEqual([{
      channel: ipcChannels.updatesStatus,
      value: {
        current_version: "0.1.0",
        schema_version: 1,
        state: "checking",
      },
    }]);
  });

  it("applies sender, frame, and strict request validation to every method", async () => {
    const value = harness();
    registerIpcHandlers(value.dependencies);

    for (const [channel] of methods) {
      await expect(handlerFor(value, channel)({
        sender: value.sender,
        senderFrame: {},
      }, {})).resolves.toMatchObject({
        error: { code: "DESKTOP_FOUNDATION_IPC_UNTRUSTED_SENDER" },
        ok: false,
      });
      await expect(handlerFor(value, channel)(value.event, {
        feed_url: "https://attacker.invalid",
      })).resolves.toMatchObject({
        error: { code: "DESKTOP_FOUNDATION_IPC_INVALID_REQUEST" },
        ok: false,
      });
    }
    expect(value.updates.calls).toEqual([]);
  });

  it("returns the ready installer status when dismissing a reminder", async () => {
    const value = harness();
    registerIpcHandlers(value.dependencies);
    const ready = { ...IDLE, state: "ready", version: "0.2.0" } as const;
    value.updates.dismissReminder.mockReturnValueOnce(ready);

    await expect(handlerFor(value, ipcChannels.updatesDismissReminder)(value.event, {}))
      .resolves.toEqual({ ok: true, value: ready });
    expect(value.updates.dismissReminder).toHaveBeenCalledExactlyOnceWith();
    expect(value.updates.download).not.toHaveBeenCalled();
    expect(value.updates.restartAndInstall).not.toHaveBeenCalled();
  });

  it("revokes status delivery on navigation and teardown", async () => {
    const value = harness();
    const registration = registerIpcHandlers(value.dependencies);
    await handlerFor(value, ipcChannels.updatesGet)(value.event, {});

    value.senderLifecycle.emitNavigation(value.sender);
    value.updates.emit({
      current_version: "0.1.0",
      schema_version: 1,
      state: "checking",
    });
    expect(value.sender.sent).toEqual([]);

    registration.dispose();
    value.updates.emit(IDLE);
    expect(value.sender.sent).toEqual([]);
  });
});

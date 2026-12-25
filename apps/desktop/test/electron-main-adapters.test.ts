import { ipcChannels, ipcContract } from "@onepix/contracts";
import { describe, expect, it } from "vitest";

import {
  ElectronIpcMainAdapter,
  createElectronCurrentFrameResolver,
  createElectronSenderLifecycleAdapter,
  type ElectronInvokeHandler,
} from "../src/main/electron-main-adapters.js";
import type { IpcHandler, IpcSender } from "../src/main/ipc-handlers.js";

class FakeIpcMain {
  readonly handlers = new Map<string, ElectronInvokeHandler>();
  readonly registrations = new Map<string, number>();
  throwOnHandle = false;

  handle(channel: string, handler: ElectronInvokeHandler): void {
    if (this.throwOnHandle || this.handlers.has(channel)) {
      throw new Error("physical channel already owned");
    }
    this.handlers.set(channel, handler);
    this.registrations.set(channel, (this.registrations.get(channel) ?? 0) + 1);
  }
}

class FakeSender implements IpcSender {
  destroyed = false;
  throwOnDestroyed = false;
  readonly listeners = new Map<string, Set<() => void>>();
  readonly removed: Array<{ event: string; listener: () => void }> = [];

  isDestroyed(): boolean {
    if (this.throwOnDestroyed) {
      throw new Error("destroy probe failed");
    }
    return this.destroyed;
  }

  on(event: string, listener: () => void): void {
    const listeners = this.listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.listeners.set(event, listeners);
  }

  once(event: string, listener: () => void): void {
    this.on(event, listener);
  }

  removeListener(event: string, listener: () => void): void {
    this.removed.push({ event, listener });
    this.listeners.get(event)?.delete(listener);
  }

  send(): void {}
}

describe("ElectronIpcMainAdapter", () => {
  it("keeps one physical router while strongly comparing logical handlers", async () => {
    const ipcMain = new FakeIpcMain();
    const adapter = new ElectronIpcMainAdapter(ipcMain);
    const first: IpcHandler = async () => ({ owner: "first" });
    const second: IpcHandler = async () => ({ owner: "second" });

    expect(adapter.exchangeHandler(ipcChannels.healthGet, undefined, first)).toBe(true);
    const router = ipcMain.handlers.get(ipcChannels.healthGet);
    expect(router).toBeDefined();
    await expect(router?.({}, {})).resolves.toEqual({ owner: "first" });

    expect(adapter.exchangeHandler(ipcChannels.healthGet, second, undefined)).toBe(false);
    expect(adapter.exchangeHandler(ipcChannels.healthGet, first, second)).toBe(true);
    await expect(router?.({}, {})).resolves.toEqual({ owner: "second" });
    expect(adapter.exchangeHandler(ipcChannels.healthGet, second, undefined)).toBe(true);
    await expect(router?.({}, {})).resolves.toEqual({
      error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE", message: "Service unavailable" },
      ok: false,
    });

    expect(adapter.exchangeHandler(ipcChannels.healthGet, undefined, first)).toBe(true);
    expect(ipcMain.registrations.get(ipcChannels.healthGet)).toBe(1);
    expect(ipcMain.handlers.get(ipcChannels.healthGet)).toBe(router);
  });

  it("returns the current typed unavailable response while a task-session router has no owner", async () => {
    const ipcMain = new FakeIpcMain();
    const adapter = new ElectronIpcMainAdapter(ipcMain);
    const handler: IpcHandler = async () => ({ owner: "original" });
    const channel = ipcChannels.taskSessionList;
    expect(adapter.exchangeHandler(channel, undefined, handler)).toBe(true);
    const router = ipcMain.handlers.get(channel)!;
    expect(adapter.exchangeHandler(channel, handler, undefined)).toBe(true);
    await expect(router({}, {})).resolves.toEqual({ ok: false,
      error: { code: "unavailable", retryable: true } });
    expect(adapter.exchangeHandler(channel, undefined, handler)).toBe(true);
    await expect(router({}, {})).resolves.toEqual({ owner: "original" });
    expect(ipcMain.registrations.get(channel)).toBe(1);
  });

  it.each(Object.keys(ipcContract))("returns a valid unavailable response on the retained %s router", async channel => {
    const ipcMain = new FakeIpcMain();
    const adapter = new ElectronIpcMainAdapter(ipcMain);
    const handler: IpcHandler = async () => ({});
    adapter.exchangeHandler(channel, undefined, handler);
    adapter.exchangeHandler(channel, handler, undefined);
    const response = await ipcMain.handlers.get(channel)!({}, {});
    expect(ipcContract[channel as keyof typeof ipcContract].response.safeParse(response).success).toBe(true);
  });

  it("does not mutate logical ownership when initial physical registration throws", () => {
    const ipcMain = new FakeIpcMain();
    const adapter = new ElectronIpcMainAdapter(ipcMain);
    const handler: IpcHandler = async () => ({});
    ipcMain.throwOnHandle = true;

    expect(() =>
      adapter.exchangeHandler(ipcChannels.healthGet, undefined, handler),
    ).toThrow("physical channel already owned");
    expect(ipcMain.handlers).toEqual(new Map());

    ipcMain.throwOnHandle = false;
    expect(adapter.exchangeHandler(ipcChannels.healthGet, undefined, handler)).toBe(true);
  });
});

describe("Electron Main sender adapters", () => {
  it("rejects structural frames and re-resolves branded frames by current token", () => {
    class BrandedFrame {
      static current: BrandedFrame | null = null;
      readonly frameToken = "frame-token";
      readonly processId = 17;
    }
    const resolver = createElectronCurrentFrameResolver(
      {
        fromFrameToken: (processId: number, frameToken: string) =>
          processId === 17 && frameToken === "frame-token"
            ? BrandedFrame.current
            : null,
      } as never,
    );
    const eventFrame = new BrandedFrame();
    const current = new BrandedFrame();
    BrandedFrame.current = current;

    expect(
      resolver.resolveCurrent({ frameToken: "frame-token", processId: 17 }),
    ).toBeUndefined();
    expect(resolver.resolveCurrent(eventFrame)).toBe(current);
  });

  it("invalidates subscriptions on main document navigation only, not an HTML preview frame", () => {
    const adapter = createElectronSenderLifecycleAdapter();
    const sender = new FakeSender();
    const destroyed = (): void => undefined;
    const navigated = (): void => undefined;

    const disposeDestroyed = adapter.onDestroyed(sender, destroyed);
    const disposeNavigated = adapter.onNavigated(sender, navigated);
    expect(sender.listeners.get("destroyed")).toEqual(new Set([destroyed]));
    expect(sender.listeners.has("did-frame-navigate")).toBe(false);
    expect(sender.listeners.get("did-navigate")).toEqual(new Set([navigated]));

    disposeDestroyed();
    disposeDestroyed();
    disposeNavigated();
    disposeNavigated();
    expect(sender.removed).toEqual([
      { event: "destroyed", listener: destroyed },
      { event: "did-navigate", listener: navigated },
    ]);

    sender.throwOnDestroyed = true;
    expect(adapter.isDestroyed(sender)).toBe(true);
  });
});

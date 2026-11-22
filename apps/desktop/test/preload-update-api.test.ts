import {
  ipcChannels,
  type IpcChannel,
  type UpdateStatusV1,
} from "@onepix/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  createUpdatesApi,
  type UpdateInvoker,
} from "../src/preload/update-api.js";
import { createElectronIpcRendererPort } from "../src/preload/ipc-renderer-port.js";

type RawListener = (value: unknown) => void;

const idle = Object.freeze({
  current_version: "0.1.0",
  schema_version: 1 as const,
  state: "idle" as const,
});
const downloading = Object.freeze({
  current_version: "0.1.0",
  percent: 25,
  schema_version: 1 as const,
  state: "downloading" as const,
  version: "0.2.0",
});

class UpdatePort {
  disposeAttempts = 0;
  lifecycleDisposeAttempts = 0;
  listener: RawListener | undefined;
  teardown: (() => void) | undefined;
  subscriptions = 0;

  invoke(_channel: IpcChannel, _request: unknown): Promise<unknown> {
    throw new Error("generic invoke must not be exposed");
  }

  subscribe(channel: IpcChannel, listener: RawListener): () => void {
    expect(channel).toBe(ipcChannels.updatesStatus);
    this.subscriptions += 1;
    this.listener = listener;
    return () => {
      this.disposeAttempts += 1;
      this.listener = undefined;
    };
  }

  onTeardown(listener: () => void): () => void {
    this.teardown = listener;
    return () => {
      this.lifecycleDisposeAttempts += 1;
      this.teardown = undefined;
    };
  }

  emit(value: unknown): void {
    this.listener?.(value);
  }

  destroy(): void {
    this.teardown?.();
  }
}

function harness() {
  const port = new UpdatePort();
  const invocations: Array<{ channel: IpcChannel; request: unknown }> = [];
  const invoke: UpdateInvoker = async (channel, request) => {
    invocations.push({ channel, request });
    return idle;
  };
  return { api: createUpdatesApi(port, invoke), invocations, port };
}

describe("UpdatesApi", () => {
  it("exposes six fixed methods and five closed commands", async () => {
    const { api, invocations } = harness();

    expect(Object.keys(api)).toEqual([
      "get",
      "check",
      "dismissReminder",
      "download",
      "restartAndInstall",
      "subscribe",
    ]);
    expect(Object.isFrozen(api)).toBe(true);
    await expect(api.get()).resolves.toEqual(idle);
    await expect(api.check()).resolves.toEqual(idle);
    await expect(api.dismissReminder()).resolves.toEqual(idle);
    await expect(api.download()).resolves.toEqual(idle);
    await expect(api.restartAndInstall()).resolves.toEqual(idle);
    expect(invocations).toEqual([
      { channel: ipcChannels.updatesGet, request: {} },
      { channel: ipcChannels.updatesCheck, request: {} },
      { channel: ipcChannels.updatesDismissReminder, request: {} },
      { channel: ipcChannels.updatesDownload, request: {} },
      { channel: ipcChannels.updatesRestartAndInstall, request: {} },
    ]);
    for (const forbidden of ["feed", "invoke", "path", "send", "url"]) {
      expect(api).not.toHaveProperty(forbidden);
    }
  });

  it("multiplexes listeners over one native subscription and cleans up once", () => {
    const { api, port } = harness();
    const first = vi.fn<(status: UpdateStatusV1) => void>();
    const second = vi.fn<(status: UpdateStatusV1) => void>();
    const disposeFirst = api.subscribe(first);
    const disposeSecond = api.subscribe(second);

    expect(port.subscriptions).toBe(1);
    port.emit(downloading);
    expect(first).toHaveBeenCalledWith(downloading);
    expect(second).toHaveBeenCalledWith(downloading);

    disposeFirst();
    disposeFirst();
    expect(port.disposeAttempts).toBe(0);
    disposeSecond();
    disposeSecond();
    expect(port.disposeAttempts).toBe(1);
    expect(port.lifecycleDisposeAttempts).toBe(1);
  });

  it("reference-counts a repeated listener without duplicating delivery", () => {
    const { api, port } = harness();
    const listener = vi.fn<(status: UpdateStatusV1) => void>();
    const disposeFirst = api.subscribe(listener);
    const disposeSecond = api.subscribe(listener);

    port.emit(downloading);
    expect(listener).toHaveBeenCalledTimes(1);
    disposeFirst();
    port.emit(idle);
    expect(listener).toHaveBeenCalledTimes(2);
    disposeSecond();
    expect(port.disposeAttempts).toBe(1);
  });

  it("drops malformed events and isolates listener failures", () => {
    const { api, port } = harness();
    const first = vi.fn(() => {
      throw new Error("Renderer listener /private/failure");
    });
    const second = vi.fn<(status: UpdateStatusV1) => void>();
    api.subscribe(first);
    api.subscribe(second);

    port.emit({ ...downloading, percent: 101 });
    port.emit({ ...downloading, artifact_path: "/private/update.zip" });
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();

    port.emit(downloading);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledWith(downloading);
  });

  it("observes rejected listener thenables without exposing them", () => {
    const { api, port } = harness();
    const then = vi.fn(
      (_resolve: () => void, reject: (reason: unknown) => void) => {
        reject(new Error("Renderer listener /private/async-failure"));
      },
    );
    api.subscribe((() => ({ then })) as never);

    expect(() => port.emit(downloading)).not.toThrow();
    expect(then).toHaveBeenCalledTimes(1);
  });

  it("releases subscription ownership when the Renderer is destroyed", () => {
    const { api, port } = harness();
    const listener = vi.fn<(status: UpdateStatusV1) => void>();
    const dispose = api.subscribe(listener);

    port.destroy();
    port.emit(downloading);
    expect(listener).not.toHaveBeenCalled();
    expect(port.disposeAttempts).toBe(1);
    expect(port.lifecycleDisposeAttempts).toBe(1);
    dispose();
    expect(port.disposeAttempts).toBe(1);
  });

  it("rejects a non-function listener without creating ownership", () => {
    const { api, port } = harness();

    expect(() => api.subscribe(undefined as never)).toThrow(
      "Update listener is invalid",
    );
    expect(port.subscriptions).toBe(0);
  });
});

describe("Electron IPC Renderer port lifecycle", () => {
  it("maps fixed events and releases teardown listeners on navigation", async () => {
    const ipcListeners = new Map<string, (...args: unknown[]) => void>();
    const lifecycleListeners = new Map<string, () => void>();
    const renderer = {
      invoke: vi.fn(async () => ({ ok: true })),
      on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
        ipcListeners.set(channel, listener);
        return renderer;
      }),
      removeListener: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
        if (ipcListeners.get(channel) === listener) ipcListeners.delete(channel);
        return renderer;
      }),
    };
    const lifecycle = {
      addEventListener: vi.fn((type: string, listener: () => void) => {
        lifecycleListeners.set(type, listener);
      }),
      removeEventListener: vi.fn((type: string, listener: () => void) => {
        if (lifecycleListeners.get(type) === listener) lifecycleListeners.delete(type);
      }),
    };
    const port = createElectronIpcRendererPort(
      renderer as never,
      lifecycle as never,
    );
    const receive = vi.fn();
    const disposeEvent = port.subscribe(ipcChannels.updatesStatus, receive);
    const teardown = vi.fn();
    port.onTeardown?.(teardown);

    ipcListeners.get(ipcChannels.updatesStatus)?.({}, downloading);
    expect(receive).toHaveBeenCalledWith(downloading);
    lifecycleListeners.get("pagehide")?.();
    lifecycleListeners.get("unload")?.();
    expect(teardown).toHaveBeenCalledTimes(1);
    expect(lifecycleListeners.size).toBe(0);

    await expect(port.invoke(ipcChannels.updatesGet, {})).resolves.toEqual({
      ok: true,
    });
    disposeEvent();
    expect(renderer.removeListener).toHaveBeenCalledTimes(1);
  });
});

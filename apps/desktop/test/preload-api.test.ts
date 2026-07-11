import { ipcChannels, type IpcChannel } from "@onepix/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  createOnePixApi,
  OnePixApiError,
  type IpcRendererPort,
} from "../src/preload/api.js";

type PortListener = (value: unknown) => void;

class FakeIpcRendererPort implements IpcRendererPort {
  readonly invocations: Array<{ channel: IpcChannel; request: unknown }> = [];
  readonly listeners = new Set<PortListener>();
  beforeInvoke: ((channel: IpcChannel, request: unknown) => void) | undefined;
  disposeAttempts = 0;
  failSubscribe: Error | undefined;
  failUnsubscribe: Error | undefined;
  invalidDisposer = false;
  invokeFailure: Error | undefined;
  nextResponse: unknown | undefined;
  onDispose: (() => void) | undefined;

  async invoke(channel: IpcChannel, request: unknown): Promise<unknown> {
    this.invocations.push({ channel, request });
    this.beforeInvoke?.(channel, request);
    if (this.invokeFailure !== undefined) {
      throw this.invokeFailure;
    }
    if (this.nextResponse !== undefined) {
      return this.nextResponse;
    }
    return responseFor(channel, request);
  }

  subscribe(channel: typeof ipcChannels.taskSubscribe, listener: PortListener): () => void {
    expect(channel).toBe(ipcChannels.taskSubscribe);
    if (this.failSubscribe !== undefined) {
      throw this.failSubscribe;
    }
    if (this.invalidDisposer) {
      return undefined as unknown as () => void;
    }
    this.listeners.add(listener);
    return () => {
      this.disposeAttempts += 1;
      this.listeners.delete(listener);
      this.onDispose?.();
      if (this.failUnsubscribe !== undefined) {
        throw this.failUnsubscribe;
      }
    };
  }

  emit(value: unknown): void {
    for (const listener of [...this.listeners]) {
      listener(value);
    }
  }
}

function responseFor(channel: IpcChannel, request: unknown): unknown {
  switch (channel) {
    case ipcChannels.dialogSelectFiles:
      return { ok: true, value: { paths: ["/media/clip.mov"] } };
    case ipcChannels.healthGet:
      return { ok: true, value: {} };
    case ipcChannels.settingsGet:
      return { ok: true, value: { settings: { theme: "dark" } } };
    case ipcChannels.settingsUpdate:
      return { ok: true, value: request };
    case ipcChannels.taskCancel:
    case ipcChannels.taskResume:
    case ipcChannels.taskSubscribe:
      return { ok: true, value: request };
    case ipcChannels.taskStart:
      return { ok: true, value: { task_id: "task_1" } };
  }
}

function expectFailure(
  error: unknown,
  code: string,
  message: string,
  forbidden: string[] = [],
): void {
  expect(error).toBeInstanceOf(OnePixApiError);
  expect(error).toMatchObject({ code, message, name: "OnePixApiError" });
  for (const value of forbidden) {
    expect(String(error)).not.toContain(value);
    expect(JSON.stringify(error)).not.toContain(value);
  }
}

describe("createOnePixApi", () => {
  it("exposes only the fixed method groups and no raw IPC or filesystem capability", () => {
    const api = createOnePixApi(new FakeIpcRendererPort());

    expect(Object.keys(api)).toEqual(["health", "task", "settings", "dialog"]);
    expect(Object.keys(api.health)).toEqual(["get"]);
    expect(Object.keys(api.task)).toEqual(["start", "cancel", "resume", "subscribe"]);
    expect(Object.keys(api.settings)).toEqual(["get", "update"]);
    expect(Object.keys(api.dialog)).toEqual(["selectFiles"]);

    for (const forbidden of ["fs", "invoke", "ipcRenderer", "on", "send", "shell", "path"]) {
      expect(api).not.toHaveProperty(forbidden);
    }
  });

  it("maps every public operation to exactly one fixed channel with ergonomic values", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);
    const unsubscribe = await api.task.subscribe("task_1", () => undefined);

    await expect(api.health.get()).resolves.toEqual({});
    await expect(api.task.start({ source: "clip.mov" })).resolves.toEqual({ task_id: "task_1" });
    await expect(api.task.cancel("task_1")).resolves.toEqual({ task_id: "task_1" });
    await expect(api.task.resume("task_1")).resolves.toEqual({ task_id: "task_1" });
    await expect(api.settings.get()).resolves.toEqual({ theme: "dark" });
    await expect(api.settings.update({ theme: "light" })).resolves.toEqual({ theme: "light" });
    await expect(api.dialog.selectFiles()).resolves.toEqual(["/media/clip.mov"]);
    unsubscribe();

    expect(port.invocations).toEqual([
      { channel: ipcChannels.taskSubscribe, request: { task_id: "task_1" } },
      { channel: ipcChannels.healthGet, request: {} },
      {
        channel: ipcChannels.taskStart,
        request: { input: { source: "clip.mov" }, schema_version: 1 },
      },
      { channel: ipcChannels.taskCancel, request: { task_id: "task_1" } },
      { channel: ipcChannels.taskResume, request: { task_id: "task_1" } },
      { channel: ipcChannels.settingsGet, request: {} },
      { channel: ipcChannels.settingsUpdate, request: { settings: { theme: "light" } } },
      { channel: ipcChannels.dialogSelectFiles, request: {} },
    ]);
  });

  it("rejects invalid and hostile caller values before any port side effect", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);
    const hostileSettings = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("/private/provider-secret");
        },
      },
    );

    await expect(api.task.cancel("Task_1")).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "M1_PRELOAD_INVALID_REQUEST", "Invalid request");
      return true;
    });
    await expect(api.settings.update(hostileSettings)).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "M1_PRELOAD_INVALID_REQUEST", "Invalid request", [
        "/private",
        "provider-secret",
      ]);
      return true;
    });
    await expect(api.task.subscribe("Task_1", () => undefined)).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "M1_PRELOAD_INVALID_REQUEST", "Invalid request");
      return true;
    });

    expect(port.invocations).toEqual([]);
    expect(port.listeners).toEqual(new Set());
  });

  it("validates returned responses and sanitizes contract, transport, and M1 failures", async () => {
    const port = new FakeIpcRendererPort();
    const api = createOnePixApi(port);

    port.nextResponse = {
      ok: true,
      value: { paths: ["/private/provider-secret.mov", 1] },
    };
    await expect(api.dialog.selectFiles()).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "M1_PRELOAD_INVALID_RESPONSE", "Request failed", [
        "/private",
        "provider-secret",
      ]);
      return true;
    });

    port.nextResponse = {
      error: { code: "M1_UTILITY_NOT_READY", message: "/private/provider-secret" },
      ok: false,
    };
    await expect(api.task.start({ source: "clip.mov" })).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "M1_UTILITY_NOT_READY", "Service unavailable", [
        "/private",
        "provider-secret",
      ]);
      return true;
    });

    port.nextResponse = {
      error: { code: "M1_EXTERNAL_/private", message: "provider-secret" },
      ok: false,
    };
    await expect(api.health.get()).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "M1_PRELOAD_FAILURE", "Request failed", [
        "/private",
        "provider-secret",
      ]);
      return true;
    });

    port.nextResponse = undefined;
    port.invokeFailure = new Error("Electron /private/provider-secret");
    await expect(api.health.get()).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "M1_PRELOAD_UNAVAILABLE", "Service unavailable", [
        "/private",
        "provider-secret",
        "Electron",
      ]);
      return true;
    });
  });

  it("delivers only validated matching task events without envelope or Electron metadata", async () => {
    const port = new FakeIpcRendererPort();
    const callback = vi.fn();
    const unsubscribe = await createOnePixApi(port).task.subscribe("task_1", callback);
    const event = { event_type: "frame_step", progress: 0.5 };

    expect(() =>
      port.emit(
        Object.defineProperty({}, "task_id", {
          get() {
            throw new Error("/private/hostile-event");
          },
        }),
      ),
    ).not.toThrow();
    port.emit({ event, task_id: "task_2" });
    port.emit({ event: { ...event, secret: "provider-secret" }, task_id: "task_1" });
    port.emit({ event, task_id: "task_1" });

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(event);
    expect(callback.mock.calls[0]).toHaveLength(1);
    unsubscribe();
  });

  it("registers before invoking, buffers matching handshake events, and removes failed registrations", async () => {
    const port = new FakeIpcRendererPort();
    const callback = vi.fn();
    port.beforeInvoke = (channel) => {
      if (channel === ipcChannels.taskSubscribe) {
        port.emit({ event: { event_type: "progress", progress: 0.25 }, task_id: "task_1" });
      }
    };

    const unsubscribe = await createOnePixApi(port).task.subscribe("task_1", callback);
    expect(callback).toHaveBeenCalledWith({ event_type: "progress", progress: 0.25 });
    unsubscribe();

    const failedPort = new FakeIpcRendererPort();
    const failedCallback = vi.fn();
    failedPort.beforeInvoke = () => {
      failedPort.emit({ event: { event_type: "progress", progress: 0.25 }, task_id: "task_1" });
    };
    failedPort.invokeFailure = new Error("registration /private/provider-secret");

    await expect(createOnePixApi(failedPort).task.subscribe("task_1", failedCallback)).rejects.toSatisfy(
      (error: unknown) => {
        expectFailure(error, "M1_PRELOAD_UNAVAILABLE", "Service unavailable");
        return true;
      },
    );
    expect(failedCallback).not.toHaveBeenCalled();
    expect(failedPort.listeners).toEqual(new Set());
    expect(failedPort.disposeAttempts).toBe(1);
  });

  it("contains registration and callback failures without duplicate listeners", async () => {
    const failingPort = new FakeIpcRendererPort();
    failingPort.failSubscribe = new Error("Electron registration failed");

    await expect(createOnePixApi(failingPort).task.subscribe("task_1", () => undefined)).rejects.toSatisfy(
      (error: unknown) => {
        expectFailure(error, "M1_PRELOAD_UNAVAILABLE", "Service unavailable", ["Electron"]);
        return true;
      },
    );
    expect(failingPort.invocations).toEqual([]);
    expect(failingPort.listeners).toEqual(new Set());

    const invalidDisposerPort = new FakeIpcRendererPort();
    invalidDisposerPort.invalidDisposer = true;
    await expect(
      createOnePixApi(invalidDisposerPort).task.subscribe("task_1", () => undefined),
    ).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "M1_PRELOAD_UNAVAILABLE", "Service unavailable");
      return true;
    });
    expect(invalidDisposerPort.invocations).toEqual([]);
    expect(invalidDisposerPort.listeners).toEqual(new Set());

    const port = new FakeIpcRendererPort();
    const callback = vi.fn(() => {
      throw new Error("renderer callback failed");
    });
    const unsubscribe = await createOnePixApi(port).task.subscribe("task_1", callback);
    expect(() => port.emit({ event: { event_type: "progress", progress: 0.5 }, task_id: "task_1" })).not.toThrow();
    unsubscribe();
    const nextUnsubscribe = await createOnePixApi(port).task.subscribe("task_1", () => undefined);
    expect(port.listeners).toHaveLength(1);
    nextUnsubscribe();
  });

  it("contains hostile port access without leaking port details", async () => {
    const port = Object.defineProperties(
      {},
      {
        invoke: {
          get() {
            throw new Error("Electron /private/provider-secret");
          },
        },
        subscribe: {
          get() {
            throw new Error("Electron /private/provider-secret");
          },
        },
      },
    ) as IpcRendererPort;
    const api = createOnePixApi(port);

    await expect(api.health.get()).rejects.toSatisfy((error: unknown) => {
      expectFailure(error, "M1_PRELOAD_UNAVAILABLE", "Service unavailable", [
        "Electron",
        "/private",
        "provider-secret",
      ]);
      return true;
    });
    await expect(api.task.subscribe("task_1", () => undefined)).rejects.toSatisfy(
      (error: unknown) => {
        expectFailure(error, "M1_PRELOAD_UNAVAILABLE", "Service unavailable", [
          "Electron",
          "/private",
          "provider-secret",
        ]);
        return true;
      },
    );
  });

  it("provides idempotent cleanup despite disposer throws and reentrancy", async () => {
    const port = new FakeIpcRendererPort();
    const callback = vi.fn();
    const unsubscribe = await createOnePixApi(port).task.subscribe("task_1", callback);
    port.failUnsubscribe = new Error("Electron disposer /private/provider-secret");
    port.onDispose = () => {
      port.emit({ event: { event_type: "progress", progress: 0.5 }, task_id: "task_1" });
      unsubscribe();
    };

    expect(() => unsubscribe()).not.toThrow();
    expect(() => unsubscribe()).not.toThrow();
    expect(port.disposeAttempts).toBe(1);
    expect(port.listeners).toEqual(new Set());
    expect(callback).not.toHaveBeenCalled();
  });
});

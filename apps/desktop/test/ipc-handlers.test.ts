import { ipcChannels, ipcContract, type UtilityCommand, type UtilityEvent } from "@onepix/contracts";
import { describe, expect, it } from "vitest";

import {
  registerIpcHandlers,
  type IpcHandler,
  type IpcMainAdapter,
} from "../src/main/ipc-handlers.js";

class FakeIpcMain implements IpcMainAdapter {
  readonly handlers = new Map<string, IpcHandler>();
  readonly removed: string[] = [];
  throwOnHandle: string | undefined;

  handle(channel: string, listener: IpcHandler): void {
    if (channel === this.throwOnHandle) {
      throw new Error("registration failed");
    }
    this.handlers.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.handlers.delete(channel);
    this.removed.push(channel);
  }
}

function trustedEvent() {
  const sent: Array<{ channel: string; value: unknown }> = [];
  return {
    sender: {
      send: (channel: string, value: unknown) => sent.push({ channel, value }),
    },
    senderFrame: {
      isMainFrame: true,
      processId: 42,
      routingId: 7,
      top: { processId: 42, routingId: 7, url: "onepix://app/index.html" },
      url: "onepix://app/index.html",
    },
    sent,
  };
}

function createDependencies(overrides: Partial<Parameters<typeof registerIpcHandlers>[0]> = {}) {
  const events = new Set<(event: UtilityEvent) => void>();
  const commands: UtilityCommand[] = [];
  const ipcMain = new FakeIpcMain();
  return {
    commands,
    dependencies: {
      appOrigin: "onepix://app",
      clock: { now: () => new Date("2026-07-12T00:00:00.000Z") },
      dialogService: { selectFiles: async () => ["/media/clip.mov"] },
      ipcMain,
      nextRequestId: () => "request_1",
      nextTaskId: () => "task_1",
      settingsService: {
        get: async () => ({ theme: "dark" }),
        update: async (settings: Record<string, unknown>) => settings,
      },
      utility: {
        request: (command: UtilityCommand) => commands.push(command),
        subscribe: (listener: (event: UtilityEvent) => void) => {
          events.add(listener);
          return () => events.delete(listener);
        },
      },
      utilityHealth: { isReady: () => false },
      ...overrides,
    },
    emit: (event: UtilityEvent) => {
      for (const listener of [...events]) {
        listener(event);
      }
    },
    ipcMain,
  };
}

describe("registerIpcHandlers", () => {
  it("registers every contract channel exactly once and unregisters idempotently", () => {
    const { dependencies, ipcMain } = createDependencies();
    const first = registerIpcHandlers(dependencies);
    const second = registerIpcHandlers(dependencies);

    expect([...ipcMain.handlers.keys()].sort()).toEqual(Object.keys(ipcContract).sort());
    expect(ipcMain.removed).toHaveLength(Object.keys(ipcContract).length);
    first.dispose();
    second.dispose();
    second.dispose();
    expect(ipcMain.handlers).toEqual(new Map());
  });

  it("rolls back partially registered handlers when an adapter rejects registration", () => {
    const { dependencies, ipcMain } = createDependencies();
    ipcMain.throwOnHandle = ipcChannels.taskStart;

    expect(() => registerIpcHandlers(dependencies)).toThrow("registration failed");
    expect(ipcMain.handlers).toEqual(new Map());
    expect(ipcMain.removed.sort()).toEqual(Object.keys(ipcContract).sort());
  });

  it("rejects untrusted senders and malformed requests with strict sanitized failures", async () => {
    const { dependencies, ipcMain } = createDependencies();
    registerIpcHandlers(dependencies);
    const handler = ipcMain.handlers.get(ipcChannels.settingsGet);
    if (handler === undefined) {
      throw new Error("settings handler was not registered");
    }

    const untrusted = await handler({ senderFrame: { url: "file:///tmp/app.html" } }, {});
    expect(untrusted).toEqual({
      error: { code: "M1_IPC_UNTRUSTED_SENDER", message: "Untrusted sender" },
      ok: false,
    });

    const malformed = await handler(trustedEvent(), { provider_secret: "must-not-leak" });
    expect(malformed).toEqual({
      error: { code: "M1_IPC_INVALID_REQUEST", message: "Invalid request" },
      ok: false,
    });
    expect(JSON.stringify(malformed)).not.toContain("must-not-leak");
  });

  it("gates utility task calls until health is ready", async () => {
    const { commands, dependencies, ipcMain } = createDependencies();
    registerIpcHandlers(dependencies);
    const handler = ipcMain.handlers.get(ipcChannels.taskStart);
    if (handler === undefined) {
      throw new Error("task start handler was not registered");
    }

    const response = await handler(trustedEvent(), { input: {}, schema_version: 1 });
    expect(response).toEqual({
      error: { code: "M1_UTILITY_NOT_READY", message: "Service unavailable" },
      ok: false,
    });
    expect(commands).toEqual([]);
  });

  it("validates responses and event delivery without exposing errors", async () => {
    const { dependencies, emit, ipcMain } = createDependencies({
      settingsService: {
        get: async () => ({ unsupported: new Date("2026-07-12T00:00:00.000Z") }),
        update: async () => {
          throw new Error("/private/secret provider-secret");
        },
      },
      utilityHealth: { isReady: () => true },
    });
    registerIpcHandlers(dependencies);

    const settingsGet = ipcMain.handlers.get(ipcChannels.settingsGet);
    const settingsUpdate = ipcMain.handlers.get(ipcChannels.settingsUpdate);
    const subscribe = ipcMain.handlers.get(ipcChannels.taskSubscribe);
    if (settingsGet === undefined || settingsUpdate === undefined || subscribe === undefined) {
      throw new Error("required handlers were not registered");
    }

    expect(await settingsGet(trustedEvent(), {})).toEqual({
      error: { code: "M1_IPC_INVALID_RESPONSE", message: "Request failed" },
      ok: false,
    });
    const exception = await settingsUpdate(trustedEvent(), { settings: { theme: "dark" } });
    expect(exception).toEqual({
      error: { code: "M1_IPC_INTERNAL", message: "Request failed" },
      ok: false,
    });
    expect(JSON.stringify(exception)).not.toMatch(/private|provider-secret/);

    const event = trustedEvent();
    expect(await subscribe(event, { task_id: "task_1" })).toEqual({
      ok: true,
      value: { task_id: "task_1" },
    });
    emit({
      event: { event_type: "progress", progress: 0.5 },
      request_id: "request_1",
      schema_version: 1,
      task_id: "task_1",
      timestamp: "2026-07-12T00:00:00.000Z",
      type: "task.event",
    });
    expect(event.sent).toEqual([
      {
        channel: ipcChannels.taskSubscribe,
        value: {
          event: { event_type: "progress", progress: 0.5 },
          task_id: "task_1",
        },
      },
    ]);
    expect(ipcContract[ipcChannels.taskSubscribe].event?.safeParse(event.sent[0]?.value).success)
      .toBe(true);
  });
});

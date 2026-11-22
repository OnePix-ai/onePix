import { describe, expect, it, vi } from "vitest";
import type { MessageBoxOptions } from "electron";
import type { UpdateStatusV1 } from "@onepix/contracts";
import { UpdateCoordinator, type AdapterUpdateEvent } from "../src/main/update-coordinator.js";
import { DesktopUpdatePresentation } from "../src/main/desktop-update-presentation.js";

const available = { schema_version: 1, current_version: "0.1.0", state: "available", version: "0.2.0" } satisfies UpdateStatusV1;
const ready = { ...available, state: "ready" } satisfies UpdateStatusV1;
function harness(initial: UpdateStatusV1 = { schema_version: 1, current_version: "0.1.0", state: "idle" }, inAppReminders = false) {
  let status = initial;
  let locale: "en-US" | "zh-CN" = "zh-CN";
  const listeners = new Set<(value: UpdateStatusV1) => void>();
  const emit = (value: UpdateStatusV1) => { status = value; for (const listener of listeners) listener(value); };
  const updates = {
    get: () => status,
    check: vi.fn(async () => status),
    download: vi.fn(async () => { emit({ ...available, state: "downloading", percent: 0 }); return status; }),
    restartAndInstall: vi.fn(async () => status),
    subscribe: (listener: (value: UpdateStatusV1) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  const dialogs: MessageBoxOptions[] = [];
  const responses: Array<number | Promise<number>> = [];
  const onDismissReminder = vi.fn();
  const controller = new DesktopUpdatePresentation({
    updates, inAppReminders, locale: () => locale,
    showDialog: async options => { dialogs.push(options); return { response: await (responses.shift() ?? 1) }; },
    onError: vi.fn(), onDismissReminder,
  });
  return { controller, updates, dialogs, responses, emit, listeners, onDismissReminder, setLocale: (value: typeof locale) => { locale = value; } };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe("native update presentation", () => {
  it("honors Later from an explicit menu check for a ready update", async () => {
    const h = harness(ready, true);
    await h.controller.checkForUpdates();
    expect(h.onDismissReminder).toHaveBeenCalledOnce();
    expect(h.updates.restartAndInstall).not.toHaveBeenCalled();
    h.controller.dispose();
  });

  it("leaves startup reminders to the app even when automatic download is off", async () => {
    const h = harness(undefined, true);
    h.emit({ ...available, reminder: true });
    h.emit({ ...ready, reminder: true });
    h.emit({ ...available, state: "deferred", reason: "active_tasks", reminder: true });
    await settle();
    expect(h.dialogs).toEqual([]);
    h.controller.dispose();
  });

  it("shows install for a downloaded public update without background download prompts", async () => {
    const status = { ...ready, release: { manual_install: true, automatic_download: true } } as const;
    const h = harness(undefined, true);
    h.emit(available);
    h.emit(status);
    await settle();
    expect(h.dialogs).toEqual([]);
    h.responses.push(0);
    await h.controller.checkForUpdates();
    expect(h.dialogs[0]?.buttons).toEqual(["安装更新", "稍后"]);
    expect(h.updates.download).not.toHaveBeenCalled();
    expect(h.updates.restartAndInstall).toHaveBeenCalledOnce();
    h.emit({ ...status, reminder: true });
    await settle();
    expect(h.dialogs).toHaveLength(1);
    h.controller.dispose();
  });

  it("offers an already available startup result even if it predates the subscription", async () => {
    const h = harness(available);
    await settle();
    expect(h.dialogs).toHaveLength(1);
    h.controller.dispose();
  });

  it("coalesces simultaneous manual checks and shows one offer", async () => {
    const h = harness();
    h.updates.check.mockImplementationOnce(async () => { h.emit(available); return available; });
    await Promise.all([h.controller.checkForUpdates(), h.controller.checkForUpdates()]);
    expect(h.updates.check).toHaveBeenCalledOnce();
    expect(h.dialogs).toHaveLength(1);
    h.controller.dispose();
  });

  it("requires consent, downloads in background, and asks again before installation", async () => {
    const h = harness();
    h.responses.push(0, 0);
    h.emit(available);
    await settle();
    expect(h.dialogs[0]).toMatchObject({ buttons: ["更新", "取消"], cancelId: 1 });
    expect(h.updates.download).toHaveBeenCalledTimes(1);
    expect(h.updates.restartAndInstall).not.toHaveBeenCalled();
    h.emit(ready);
    await settle();
    expect(h.dialogs[1]?.buttons).toEqual(["重启并覆盖安装", "稍后"]);
    expect(h.updates.restartAndInstall).toHaveBeenCalledTimes(1);
    h.controller.dispose();
  });

  it("still offers installation when a manually accepted download completes immediately", async () => {
    const h = harness();
    h.emit(available); await settle();
    h.updates.download.mockImplementationOnce(async () => { h.emit(ready); return ready; });
    h.responses.push(0, 1);
    await h.controller.checkForUpdates(); await settle();
    expect(h.dialogs).toHaveLength(3);
    expect(h.dialogs[2]?.message).toBe("更新已下载完成");
    h.controller.dispose();
  });

  it("cancels without downloading, deduplicates automatic offers and permits a manual retry", async () => {
    const h = harness();
    h.emit(available); h.emit(available);
    await settle();
    expect(h.dialogs).toHaveLength(1);
    expect(h.updates.download).not.toHaveBeenCalled();
    h.responses.push(0);
    await h.controller.checkForUpdates();
    expect(h.dialogs).toHaveLength(2);
    expect(h.updates.download).toHaveBeenCalledTimes(1);
    h.controller.dispose();
  });

  it("serializes dialogs and does not lose completion while another offer is open", async () => {
    const h = harness();
    let resolve!: (response: number) => void;
    h.responses.push(new Promise<number>(done => { resolve = done; }));
    h.emit(available);
    await settle();
    h.emit(ready);
    expect(h.dialogs).toHaveLength(1);
    resolve(0);
    await settle();
    expect(h.updates.download).not.toHaveBeenCalled();
    expect(h.dialogs).toHaveLength(2);
    h.controller.dispose();
  });

  it("ignores consent after disposal and removes its subscription", async () => {
    const h = harness();
    let resolve!: (response: number) => void;
    h.responses.push(new Promise<number>(done => { resolve = done; }));
    h.emit(available); await settle();
    h.controller.dispose(); resolve(0); await settle();
    expect(h.updates.download).not.toHaveBeenCalled();
    expect(h.listeners.size).toBe(0);
  });

  it("uses the current language and explains manual no-update, download, deferred and unavailable results", async () => {
    const h = harness();
    h.setLocale("en-US");
    for (const status of [
      { schema_version: 1, current_version: "0.1.0", state: "not_available" },
      { ...available, state: "downloading", percent: 42 },
      { ...available, state: "deferred", reason: "active_tasks" },
      { schema_version: 1, current_version: "0.1.0", state: "error", code: "UNAVAILABLE", retryable: false },
    ] as UpdateStatusV1[]) {
      h.emit(status); await settle();
      await h.controller.checkForUpdates();
    }
    expect(h.dialogs.some(d => d.message?.includes("up to date"))).toBe(true);
    expect(h.dialogs.some(d => d.detail?.includes("42%"))).toBe(true);
    expect(h.dialogs.some(d => d.detail?.includes("tasks"))).toBe(true);
    expect(h.dialogs.some(d => d.detail?.includes("signed"))).toBe(true);
    h.controller.dispose();
  });

  it("lets the menu retry a deferred installation after tasks finish", async () => {
    const h = harness();
    h.emit({ ...available, state: "deferred", reason: "active_tasks" }); await settle();
    h.responses.push(0);
    await h.controller.checkForUpdates(); await settle();
    expect(h.updates.restartAndInstall).toHaveBeenCalledOnce();
    h.controller.dispose();
  });

  it("reports asynchronous installer errors after the install command has returned", async () => {
    const h = harness();
    h.responses.push(0);
    h.emit(ready); await settle();
    expect(h.updates.restartAndInstall).toHaveBeenCalledOnce();
    h.emit({ schema_version: 1, current_version: "0.1.0", state: "error", code: "SIGNATURE", retryable: false });
    await settle();
    expect(h.dialogs).toHaveLength(2);
    expect(h.dialogs[1]?.type).toBe("warning");
    h.controller.dispose();
  });

  it("shares the real coordinator's task protection and retries without a duplicate ready prompt", async () => {
    const listeners = new Set<(event: AdapterUpdateEvent) => void>();
    let active = true;
    let rejectInstall!: (reason: unknown) => void;
    const install = vi.fn(() => new Promise<never>((_done, reject) => { rejectInstall = reject; }));
    const coordinator = new UpdateCoordinator({
      currentVersion: "0.1.0", channel: "stable", logger: { error: vi.fn() },
      activity: { isActive: () => active },
      adapter: {
        check: async () => ({ state: "available", channel: "stable", generation: 1, version: "0.2.0" }),
        download: async () => {
          for (const listener of listeners) listener({ type: "downloaded", generation: 1, channel: "stable",
            version: "0.2.0", integrity: "verified", signature: "verified" });
        },
        install, dispose: async () => undefined,
        subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      },
    });
    const dialogs: MessageBoxOptions[] = [];
    const responses = [0, 0, 0];
    const controller = new DesktopUpdatePresentation({
      updates: coordinator, locale: () => "en-US", onError: vi.fn(),
      showDialog: async options => { dialogs.push(options); return { response: responses.shift() ?? 1 }; },
    });
    await controller.checkForUpdates(); await settle();
    expect(coordinator.get().state).toBe("deferred");
    expect(install).not.toHaveBeenCalled();
    expect(dialogs).toHaveLength(3);
    active = false;
    responses.push(0);
    await controller.checkForUpdates(); await settle();
    expect(install).toHaveBeenCalledOnce();
    expect(dialogs).toHaveLength(4);
    rejectInstall(new Error("Native install failed")); await settle();
    expect(dialogs).toHaveLength(5);
    expect(dialogs[4]?.type).toBe("warning");
    controller.dispose(); await coordinator.dispose();
  });

  it("reports asynchronous install failures when installation was started from Settings", async () => {
    const h = harness();
    h.emit(ready); await settle();
    await h.updates.restartAndInstall();
    h.emit({ schema_version: 1, current_version: "0.1.0", state: "error", code: "SIGNATURE", retryable: false });
    await settle();
    expect(h.dialogs).toHaveLength(2);
    expect(h.dialogs[1]?.type).toBe("warning");
    h.controller.dispose();
  });

  it("keeps startup failures quiet but reports download failures", async () => {
    const h = harness();
    const failure: UpdateStatusV1 = { schema_version: 1, current_version: "0.1.0", state: "error", code: "NETWORK", retryable: true };
    h.emit(failure); await settle(); expect(h.dialogs).toHaveLength(0);
    h.emit({ ...available, state: "downloading", percent: 20 });
    h.emit(failure); await settle(); expect(h.dialogs).toHaveLength(1);
    h.controller.dispose();
  });
});

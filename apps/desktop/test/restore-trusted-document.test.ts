import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { describe, expect, it, vi } from "vitest";
import { createRendererRecoveryController } from "../src/main/renderer-recovery.js";
import { restoreTrustedDocument } from "../src/main/restore-trusted-document.js";
import { trustedAppUrl } from "../src/main/security-policy.js";

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
function windowHarness(url = trustedAppUrl) {
  const webContents = Object.assign(new EventEmitter(), {
    getURL: vi.fn(() => url), reloadIgnoringCache: vi.fn(), stop: vi.fn(),
  });
  const window = Object.assign(new EventEmitter(), { webContents, loadURL: vi.fn(async () => undefined) });
  const waiters = () => webContents.listenerCount("did-finish-load") + webContents.listenerCount("did-fail-load") + window.listenerCount("closed");
  return { window, port: window as unknown as BrowserWindow, webContents, waiters };
}

describe("trusted document restoration", () => {
  it.each(["deadline", "another crash", "dispose"] as const)("removes all native waiters and stops the load after %s", async reason => {
    vi.useFakeTimers();
    const h = windowHarness(), chooseRecovery = vi.fn(() => new Promise<"reload" | "close">(() => undefined));
    const recovery = createRendererRecoveryController({ isAvailable: () => true, reload: signal => restoreTrustedDocument(h.port, signal), chooseRecovery, close: vi.fn(), onFailure: vi.fn() });
    try {
      recovery.rendererGone("crashed"); await flush(); expect(h.waiters()).toBe(3);
      if (reason === "deadline") await vi.advanceTimersByTimeAsync(10_000);
      else if (reason === "another crash") recovery.rendererGone("oom");
      else recovery.dispose();
      await flush();
      expect(h.waiters()).toBe(0); expect(h.webContents.stop).toHaveBeenCalledOnce();
      expect(chooseRecovery).toHaveBeenCalledTimes(reason === "dispose" ? 0 : 1);
      recovery.dispose(); expect(vi.getTimerCount()).toBe(0);
    } finally { recovery.dispose(); vi.useRealTimers(); }
  });
  it("loads only the trusted URL and releases waiters on successful completion", async () => {
    const h = windowHarness("onepix://app/index.html#tasks");
    const result = restoreTrustedDocument(h.port);
    expect(h.window.loadURL).toHaveBeenCalledWith(trustedAppUrl);
    h.webContents.getURL.mockReturnValue(trustedAppUrl); h.webContents.emit("did-finish-load");
    await result; expect(h.waiters()).toBe(0);
  });
  it("rejects unexpected documents, main frame failures, closed windows and immediate cancellation", async () => {
    const wrong = windowHarness(); const wrongResult = restoreTrustedDocument(wrong.port);
    wrong.webContents.getURL.mockReturnValue("https://example.invalid"); wrong.webContents.emit("did-finish-load");
    await expect(wrongResult).rejects.toThrow("unexpected URL"); expect(wrong.waiters()).toBe(0);
    const failed = windowHarness(); const failedResult = restoreTrustedDocument(failed.port);
    failed.webContents.emit("did-fail-load", {}, -3, "failed", trustedAppUrl, false); expect(failed.waiters()).toBe(3);
    failed.webContents.emit("did-fail-load", {}, -3, "failed", trustedAppUrl, true);
    await expect(failedResult).rejects.toThrow("reload failed"); expect(failed.waiters()).toBe(0);
    const closed = windowHarness(); const closedResult = restoreTrustedDocument(closed.port); closed.window.emit("closed");
    await expect(closedResult).rejects.toThrow("Window closed"); expect(closed.waiters()).toBe(0);
    const cancelled = windowHarness(); const abort = new AbortController(); abort.abort();
    await expect(restoreTrustedDocument(cancelled.port, abort.signal)).rejects.toThrow();
    expect(cancelled.waiters()).toBe(0); expect(cancelled.webContents.reloadIgnoringCache).not.toHaveBeenCalled();
  });
});

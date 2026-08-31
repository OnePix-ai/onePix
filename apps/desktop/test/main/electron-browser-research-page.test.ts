import { describe, expect, it, vi } from "vitest";

import {
  ElectronResearchBrowserPageFactory,
  type ElectronResearchSessionLike,
  type ElectronResearchWebContentsLike,
} from "../../src/main/electron-browser-research-page.js";
import { RESEARCH_EXTRACTION_SCRIPT } from "../../src/main/browser-research-host.js";

type Listener = (...args: any[]) => void;

class FakeSession implements ElectronResearchSessionLike {
  beforeRequest: Listener | undefined;
  download: Listener | undefined;
  readonly clearStorageData = vi.fn(async () => undefined);
  readonly setPermissionCheckHandler = vi.fn();
  readonly setPermissionRequestHandler = vi.fn();
  readonly webRequest = {
    onBeforeRequest: vi.fn((_filter: unknown, listener: Listener | null) => {
      this.beforeRequest = listener ?? undefined;
    }),
  };
  on(_event: "will-download", listener: Listener): void { this.download = listener; }
  removeListener(_event: "will-download", listener: Listener): void {
    if (this.download === listener) this.download = undefined;
  }
}

class FakeWebContents implements ElectronResearchWebContentsLike {
  listeners = new Map<string, Listener>();
  popupHandler: (() => { action: "deny" }) | undefined;
  readonly close = vi.fn();
  readonly executeJavaScript = vi.fn(async () => ({
    canonical_url: "https://example.com/",
    links: [],
    text: "Evidence",
    title: "Example",
  }));
  readonly isDestroyed = vi.fn(() => false);
  readonly loadURL = vi.fn<(url: string) => Promise<void>>(async () => undefined);
  readonly stop = vi.fn();
  on(event: "will-navigate", listener: Listener): void { this.listeners.set(event, listener); }
  removeListener(event: "will-navigate", listener: Listener): void {
    if (this.listeners.get(event) === listener) this.listeners.delete(event);
  }
  setWindowOpenHandler(handler: () => { action: "deny" }): void { this.popupHandler = handler; }
}

function fixture() {
  const session = new FakeSession();
  const webContents = new FakeWebContents();
  const createView = vi.fn(() => ({ webContents }));
  const sessionFromPartition = vi.fn(() => session);
  const factory = new ElectronResearchBrowserPageFactory({
    createView,
    sessionFromPartition,
  });
  return { createView, factory, session, sessionFromPartition, webContents };
}

const secureOptions = {
  authorizeUrl: async (url: string) => url === "https://example.com/allowed",
  denyDownloads: true as const,
  denyPermissions: true as const,
  denyPopups: true as const,
  partition: "onepix-research-fixture",
  webPreferences: {
    contextIsolation: true as const,
    nodeIntegration: false as const,
    sandbox: true as const,
    webSecurity: true as const,
  },
};

describe("ElectronResearchBrowserPageFactory", () => {
  it("creates a memory-only page with deny-by-default Electron policies", async () => {
    const f = fixture();
    const page = await f.factory.create(secureOptions);

    expect(f.sessionFromPartition).toHaveBeenCalledWith(
      "onepix-research-fixture",
      { cache: false },
    );
    expect(f.createView).toHaveBeenCalledWith({
      webPreferences: {
        ...secureOptions.webPreferences,
        session: f.session,
      },
    });
    expect(f.session.setPermissionCheckHandler.mock.calls[0]?.[0]()).toBe(false);
    const permissionCallback = vi.fn();
    f.session.setPermissionRequestHandler.mock.calls[0]?.[0](undefined, "camera", permissionCallback);
    expect(permissionCallback).toHaveBeenCalledWith(false);
    expect(f.webContents.popupHandler?.()).toEqual({ action: "deny" });

    const preventDownload = vi.fn();
    f.session.download?.({ preventDefault: preventDownload });
    expect(preventDownload).toHaveBeenCalledOnce();

    const navigationEvent = { preventDefault: vi.fn() };
    f.webContents.listeners.get("will-navigate")?.(navigationEvent);
    expect(navigationEvent.preventDefault).toHaveBeenCalledOnce();

    const allowed = vi.fn();
    f.session.beforeRequest?.(
      { url: "https://example.com/allowed" },
      allowed,
    );
    await Promise.resolve();
    expect(allowed).toHaveBeenCalledWith({ cancel: false });

    const denied = vi.fn();
    f.session.beforeRequest?.({ url: "http://127.0.0.1/" }, denied);
    await Promise.resolve();
    expect(denied).toHaveBeenCalledWith({ cancel: true });

    await expect(page.extract("document.cookie")).rejects.toThrow("fixed extraction");
    await page.extract(RESEARCH_EXTRACTION_SCRIPT);
    expect(f.webContents.executeJavaScript).toHaveBeenCalledWith(
      RESEARCH_EXTRACTION_SCRIPT,
      true,
    );
  });

  it("stops an aborted load and releases the ephemeral session", async () => {
    const f = fixture();
    let settleLoad: (() => void) | undefined;
    f.webContents.loadURL.mockImplementation(() => new Promise<void>((resolve) => {
      settleLoad = resolve;
    }));
    const page = await f.factory.create(secureOptions);
    const controller = new AbortController();
    const loading = page.load("https://example.com/allowed", controller.signal);
    controller.abort();

    await expect(loading).rejects.toMatchObject({ name: "AbortError" });
    expect(f.webContents.stop).toHaveBeenCalledOnce();
    settleLoad?.();

    page.close();
    expect(f.webContents.close).toHaveBeenCalledWith({ waitForBeforeUnload: false });
    expect(f.session.clearStorageData).toHaveBeenCalledOnce();
    expect(f.session.beforeRequest).toBeUndefined();
  });
});

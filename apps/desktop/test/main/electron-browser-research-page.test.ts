import { describe, expect, it, vi } from "vitest";

import {
  ElectronResearchBrowserPageFactory,
  RESEARCH_USER_ACTION_CHECK_SCRIPT,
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
  readonly executeJavaScript = vi.fn<
    (script: string, userGesture: boolean) => Promise<unknown>
  >(async () => ({
    canonical_url: "https://example.com/",
    links: [],
    text: "Evidence",
    title: "Example",
  }));
  readonly getURL = vi.fn(() => "https://accounts.example.com/login");
  readonly isDestroyed = vi.fn(() => false);
  readonly loadURL = vi.fn<(url: string) => Promise<void>>(async () => undefined);
  readonly stop = vi.fn();
  on(event: "will-navigate" | "did-navigate" | "page-title-updated", listener: Listener): void {
    this.listeners.set(event, listener);
  }
  removeListener(event: "will-navigate" | "did-navigate" | "page-title-updated", listener: Listener): void {
    if (this.listeners.get(event) === listener) this.listeners.delete(event);
  }
  setWindowOpenHandler(handler: () => { action: "deny" }): void { this.popupHandler = handler; }
}

function fixture() {
  const session = new FakeSession();
  const webContents = new FakeWebContents();
  const view = {
    hide: vi.fn(),
    isDestroyed: vi.fn(() => false),
    setTitle: vi.fn(),
    show: vi.fn(),
    webContents,
  };
  const createView = vi.fn(() => view);
  const sessionFromPartition = vi.fn(() => session);
  const factory = new ElectronResearchBrowserPageFactory({
    createView,
    sessionFromPartition,
  });
  return { createView, factory, session, sessionFromPartition, view, webContents };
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
  it("recognizes password and staged identity login pages without reading field values", () => {
    expect(RESEARCH_USER_ACTION_CHECK_SCRIPT).toContain("autocomplete=\"username\"");
    expect(RESEARCH_USER_ACTION_CHECK_SCRIPT).toContain("location.pathname");
    expect(RESEARCH_USER_ACTION_CHECK_SCRIPT).not.toMatch(/\.value|FormData|document\.cookie/u);
  });

  it("ignores a hidden SPA login form that remains mounted after authentication", () => {
    const hidden = {
      closest: () => hidden,
      disabled: false,
      getAttribute: () => null,
      getClientRects: () => [],
    };
    const visible = {
      closest: () => visible,
      disabled: false,
      getAttribute: () => null,
      getClientRects: () => [{}],
    };
    const evaluate = (element: typeof hidden | typeof visible): unknown => new Function(
      "document",
      "location",
      "getComputedStyle",
      `return ${RESEARCH_USER_ACTION_CHECK_SCRIPT}`,
    )(
      { querySelectorAll: () => [element] },
      { pathname: "/login" },
      () => ({ display: "block", opacity: "1", visibility: "visible" }),
    );

    expect(evaluate(hidden)).toBe(false);
    expect(evaluate(visible)).toBe(true);
  });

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

  it("shows a visible login handoff and hides it after authentication", async () => {
    const f = fixture();
    f.webContents.executeJavaScript.mockImplementation(async (script) => {
      if (script === RESEARCH_USER_ACTION_CHECK_SCRIPT) return false;
      return {
        canonical_url: "https://example.com/",
        links: [],
        requires_user_action: false,
        text: "Evidence",
        title: "Example",
      };
    });
    const page = await f.factory.create(secureOptions);

    await page.awaitUserAction(new AbortController().signal);

    f.webContents.listeners.get("did-navigate")?.({}, "https://accounts.example.com/login");
    const titleEvent = { preventDefault: vi.fn() };
    f.webContents.listeners.get("page-title-updated")?.(titleEvent);

    expect(f.view.setTitle).toHaveBeenCalledWith(
      "onePix · 临时登录会话 · accounts.example.com · 完成后任务自动继续",
    );
    expect(titleEvent.preventDefault).toHaveBeenCalledOnce();
    expect(f.view.show).toHaveBeenCalledOnce();
    expect(f.view.hide).toHaveBeenCalledOnce();
  });
});

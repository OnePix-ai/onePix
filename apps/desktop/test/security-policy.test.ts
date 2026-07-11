import { describe, expect, it } from "vitest";

import {
  contentSecurityPolicy,
  installSessionPolicy,
  secureWebPreferences,
  type SessionPolicyAdapter,
} from "../src/main/security-policy.js";
import { createMainWindow } from "../src/main/create-main-window.js";

class FakeSession implements SessionPolicyAdapter {
  beforeRequest: ((details: { resourceType: string; url: string }) => { cancel: boolean }) | undefined;
  headersReceived:
    | ((details: { responseHeaders: Record<string, string[]> }) => {
        responseHeaders: Record<string, string[]>;
      })
    | undefined;
  permissionHandler:
    | ((webContents: unknown, permission: string, callback: (allowed: boolean) => void) => void)
    | undefined;
  windowOpenHandler: ((details: unknown) => { action: "deny" }) | undefined;

  readonly webRequest = {
    onBeforeRequest: (
      listener: (details: { resourceType: string; url: string }) => { cancel: boolean },
    ) => {
      this.beforeRequest = listener;
      return () => {
        this.beforeRequest = undefined;
      };
    },
    onHeadersReceived: (
      listener: (details: { responseHeaders: Record<string, string[]> }) => {
        responseHeaders: Record<string, string[]>;
      },
    ) => {
      this.headersReceived = listener;
      return () => {
        this.headersReceived = undefined;
      };
    },
  };

  setPermissionRequestHandler(
    handler:
      | ((webContents: unknown, permission: string, callback: (allowed: boolean) => void) => void)
      | undefined,
  ): void {
    this.permissionHandler = handler;
  }

  setWindowOpenHandler(handler: ((details: unknown) => { action: "deny" }) | undefined): void {
    this.windowOpenHandler = handler;
  }
}

describe("main security policy", () => {
  it("uses the exact hardened web preferences and CSP", () => {
    expect(secureWebPreferences).toMatchObject({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    });
    expect(contentSecurityPolicy).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' onepix-media: onepix-resource: data:; media-src 'self' onepix-media:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'",
    );
  });

  it("denies external main-frame navigation, popups, and permission requests", () => {
    const session = new FakeSession();
    const dispose = installSessionPolicy(session);

    expect(session.beforeRequest?.({ resourceType: "mainFrame", url: "onepix://app/index.html" }))
      .toEqual({ cancel: false });
    expect(session.beforeRequest?.({ resourceType: "mainFrame", url: "file:///tmp/index.html" }))
      .toEqual({ cancel: true });
    expect(session.beforeRequest?.({ resourceType: "mainFrame", url: "https://onepix.invalid" }))
      .toEqual({ cancel: true });
    expect(session.beforeRequest?.({ resourceType: "image", url: "https://onepix.invalid/logo.png" }))
      .toEqual({ cancel: false });
    expect(session.windowOpenHandler?.({ url: "https://onepix.invalid" })).toEqual({ action: "deny" });

    const allowed: boolean[] = [];
    session.permissionHandler?.({}, "notifications", (value) => allowed.push(value));
    expect(allowed).toEqual([false]);

    expect(session.headersReceived?.({ responseHeaders: { "X-Frame-Options": ["DENY"] } }))
      .toEqual({
        responseHeaders: {
          "Content-Security-Policy": [contentSecurityPolicy],
          "X-Frame-Options": ["DENY"],
        },
      });

    dispose();
    dispose();
    expect(session.beforeRequest).toBeUndefined();
    expect(session.headersReceived).toBeUndefined();
    expect(session.permissionHandler).toBeUndefined();
    expect(session.windowOpenHandler).toBeUndefined();
  });

  it("creates a window with the narrow preload entry and keeps Electron objects private", async () => {
    const session = new FakeSession();
    let capturedOptions: unknown;
    const loaded: string[] = [];
    let closed: (() => void) | undefined;
    const controller = createMainWindow({
      appUrl: "onepix://app/index.html",
      createBrowserWindow: (options) => {
        capturedOptions = options;
        return {
          loadURL: async (url) => {
            loaded.push(url);
          },
          on: (_event, listener) => {
            closed = listener;
          },
          webContents: {
            setWindowOpenHandler: () => undefined,
          },
        };
      },
      preloadPath: "/opt/onePix/out/preload/index.mjs",
      session,
    });

    await Promise.resolve();
    expect(capturedOptions).toMatchObject({
      webPreferences: {
        ...secureWebPreferences,
        preload: "/opt/onePix/out/preload/index.mjs",
      },
    });
    expect(loaded).toEqual(["onepix://app/index.html"]);
    expect(controller).toEqual({ dispose: expect.any(Function) });
    expect(controller).not.toHaveProperty("window");

    closed?.();
    controller.dispose();
    expect(() =>
      createMainWindow({
        appUrl: "onepix://app/index.html",
        createBrowserWindow: () => {
          throw new Error("must not create a window for an invalid preload path");
        },
        preloadPath: "/opt/onePix/out/preload/../main/index.js",
        session,
      }),
    ).toThrow("Invalid preload entry");
  });

  it("cleans up the session policy when window construction fails", () => {
    const session = new FakeSession();

    expect(() =>
      createMainWindow({
        appUrl: "onepix://app/index.html",
        createBrowserWindow: () => {
          throw new Error("window construction failed");
        },
        preloadPath: "/opt/onePix/out/preload/index.mjs",
        session,
      }),
    ).toThrow("window construction failed");
    expect(session.beforeRequest).toBeUndefined();
    expect(session.headersReceived).toBeUndefined();
    expect(session.permissionHandler).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";

import {
  createElectronSessionPolicyAdapter,
  type ElectronSessionLike,
} from "../src/main/electron-session-policy.js";
import {
  contentSecurityPolicy,
  installSessionPolicy,
} from "../src/main/security-policy.js";

class FakeElectronSession implements ElectronSessionLike {
  beforeRequest:
    | ((
        details: { resourceType: string; url: string },
        callback: (result: { cancel: boolean }) => void,
      ) => void)
    | null = null;
  headersReceived:
    | ((
        details: { responseHeaders?: Record<string, string[]> },
        callback: (result: { responseHeaders: Record<string, string[]> }) => void,
      ) => void)
    | null = null;
  permissionCheckHandler:
    | ((
        webContents: unknown,
        permission: string,
        requestingOrigin: string,
        details?: { readonly isMainFrame?: boolean; readonly requestingUrl?: string },
      ) => boolean)
    | null = null;
  permissionRequestHandler:
    | ((
        webContents: unknown,
        permission: string,
        callback: (allowed: boolean) => void,
        details?: { readonly isMainFrame: boolean; readonly requestingUrl: string },
      ) => void)
    | null = null;

  readonly webRequest = {
    onBeforeRequest: (listener: FakeElectronSession["beforeRequest"]): void => {
      this.beforeRequest = listener;
    },
    onHeadersReceived: (listener: FakeElectronSession["headersReceived"]): void => {
      this.headersReceived = listener;
    },
  };

  setPermissionCheckHandler(handler: FakeElectronSession["permissionCheckHandler"]): void {
    this.permissionCheckHandler = handler;
  }

  setPermissionRequestHandler(handler: FakeElectronSession["permissionRequestHandler"]): void {
    this.permissionRequestHandler = handler;
  }
}

describe("createElectronSessionPolicyAdapter", () => {
  it("keeps one stable adapter per physical Electron Session", () => {
    const session = new FakeElectronSession();

    expect(createElectronSessionPolicyAdapter(session)).toBe(
      createElectronSessionPolicyAdapter(session),
    );
  });

  it("keeps the replacement policy installed after stale-owner disposal", () => {
    const session = new FakeElectronSession();
    const firstAdapter = createElectronSessionPolicyAdapter(session);
    const disposeFirst = installSessionPolicy(firstAdapter);
    const secondAdapter = createElectronSessionPolicyAdapter(session);
    const disposeSecond = installSessionPolicy(secondAdapter);

    disposeFirst();

    let beforeRequestResult: { cancel: boolean } | undefined;
    session.beforeRequest?.(
      { resourceType: "mainFrame", url: "https://fixture.invalid" },
      (result) => {
        beforeRequestResult = result;
      },
    );
    expect(beforeRequestResult).toEqual({ cancel: true });

    let headerResult: { responseHeaders: Record<string, string[]> } | undefined;
    session.headersReceived?.({ responseHeaders: {} }, (result) => {
      headerResult = result;
    });
    expect(headerResult).toEqual({
      responseHeaders: { "Content-Security-Policy": [contentSecurityPolicy] },
    });
    expect(session.permissionCheckHandler?.(null, "camera", "onepix://app")).toBe(false);
    const decisions: boolean[] = [];
    session.permissionRequestHandler?.({}, "camera", (allowed) => decisions.push(allowed));
    expect(decisions).toEqual([false]);

    disposeSecond();
    expect(session.beforeRequest).toBeNull();
    expect(session.headersReceived).toBeNull();
    expect(session.permissionCheckHandler).toBeNull();
    expect(session.permissionRequestHandler).toBeNull();
  });

  it("preserves trusted fullscreen request details through the Electron adapter", () => {
    const session = new FakeElectronSession();
    const adapter = createElectronSessionPolicyAdapter(session);
    const dispose = installSessionPolicy(adapter);
    const details = {
      isMainFrame: true,
      requestingUrl: "onepix://app/index.html#tasks",
    };
    const decisions: boolean[] = [];

    expect(session.permissionCheckHandler?.(
      null,
      "fullscreen",
      "onepix://app",
      details,
    )).toBe(true);
    session.permissionRequestHandler?.(
      {},
      "fullscreen",
      (allowed) => decisions.push(allowed),
      details,
    );
    expect(decisions).toEqual([true]);

    dispose();
  });
});

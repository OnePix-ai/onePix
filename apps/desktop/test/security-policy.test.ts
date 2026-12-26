import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { createMainWindow } from "../src/main/create-main-window.js";
import {
  contentSecurityPolicy,
  installSessionPolicy,
  secureWebPreferences,
  trustedAppOrigin,
  trustedAppUrl,
  type SessionPolicyAdapter,
} from "../src/main/security-policy.js";

type PolicyStep = "beforeRequest" | "headers" | "permissionCheck" | "permissionRequest";

class FakeSession implements SessionPolicyAdapter {
  beforeRequest: ((details: { resourceType: string; url: string }) => { cancel: boolean }) | undefined;
  headersReceived:
    | ((details: { responseHeaders: Record<string, string[]> }) => {
        responseHeaders: Record<string, string[]>;
      })
    | undefined;
  permissionCheckHandler:
    | ((
        webContents: unknown,
        permission: string,
        requestingOrigin: string,
        details?: { readonly isMainFrame?: boolean; readonly requestingUrl?: string },
      ) => boolean)
    | undefined;
  permissionRequestHandler:
    | ((
        webContents: unknown,
        permission: string,
        callback: (allowed: boolean) => void,
        details?: { readonly isMainFrame: boolean; readonly requestingUrl: string },
      ) => void)
    | undefined;
  failInstallAt: PolicyStep | undefined;
  readonly cleanupFailures = new Map<PolicyStep, number>();
  readonly cleanupOrder: PolicyStep[] = [];
  readonly installOrder: PolicyStep[] = [];

  readonly webRequest = {
    onBeforeRequest: (
      listener: (details: { resourceType: string; url: string }) => { cancel: boolean },
    ) => {
      this.install("beforeRequest");
      this.beforeRequest = listener;
      return () => this.cleanup("beforeRequest", () => {
        this.beforeRequest = undefined;
      });
    },
    onHeadersReceived: (
      listener: (details: { responseHeaders: Record<string, string[]> }) => {
        responseHeaders: Record<string, string[]>;
      },
    ) => {
      this.install("headers");
      this.headersReceived = listener;
      return () => this.cleanup("headers", () => {
        this.headersReceived = undefined;
      });
    },
  };

  setPermissionCheckHandler(handler: FakeSession["permissionCheckHandler"] | null): void {
    if (handler === null) {
      this.cleanup("permissionCheck", () => {
        this.permissionCheckHandler = undefined;
      });
      return;
    }
    this.install("permissionCheck");
    this.permissionCheckHandler = handler;
  }

  setPermissionRequestHandler(
    handler:
      | ((
          webContents: unknown,
          permission: string,
          callback: (allowed: boolean) => void,
          details?: { readonly isMainFrame: boolean; readonly requestingUrl: string },
        ) => void)
      | null,
  ): void {
    if (handler === null) {
      this.cleanup("permissionRequest", () => {
        this.permissionRequestHandler = undefined;
      });
      return;
    }
    this.install("permissionRequest");
    this.permissionRequestHandler = handler;
  }

  private cleanup(step: PolicyStep, clear: () => void): void {
    this.cleanupOrder.push(step);
    const failures = this.cleanupFailures.get(step) ?? 0;
    if (failures > 0) {
      this.cleanupFailures.set(step, failures - 1);
      throw new Error(`cleanup failed: ${step}`);
    }
    clear();
  }

  private install(step: PolicyStep): void {
    if (this.failInstallAt === step) {
      throw new Error(`install failed: ${step}`);
    }
    this.installOrder.push(step);
  }
}

interface WindowHarnessOptions {
  destroyFailures?: number;
  listenerDisposalFailure?: () => unknown;
  listenerDisposalFailures?: number;
  failAt?:
    | "close-during-listener"
    | "close-during-load"
    | "factory"
    | "listener"
    | "load-reject"
    | "load-sync"
    | "navigation"
    | "popup";
}

function createWindowHarness(options: WindowHarnessOptions = {}) {
  const appRoot = resolve("fixtures", "onepix-app");
  const session = new FakeSession();
  let closeListener: (() => void) | undefined;
  let destroyed = false;
  let destroyCalls = 0;
  let destroyFailures = options.destroyFailures ?? 0;
  let listenerDisposalFailures = options.listenerDisposalFailures ?? 0;
  let listenerDisposals = 0;
  let navigationListenerDisposals = 0;
  let created = 0;
  const loaded: string[] = [];
  let willNavigateHandler: ((url: string) => boolean) | undefined;
  let windowOpenHandler: (() => { action: "deny" }) | undefined;

  const dependencies = {
    appRoot,
    appUrl: "onepix://app/index.html",
    createBrowserWindow: (windowOptions: unknown) => {
      created += 1;
      if (options.failAt === "factory") {
        throw new Error("window factory failed");
      }
      return {
        destroy(): void {
          destroyCalls += 1;
          if (destroyFailures > 0) {
            destroyFailures -= 1;
            throw new Error("destroy failed");
          }
          destroyed = true;
        },
        isDestroyed: () => destroyed,
        loadURL(url: string): Promise<void> {
          loaded.push(url);
          if (options.failAt === "load-sync") {
            throw new Error("load sync failed");
          }
          if (options.failAt === "load-reject") {
            return Promise.reject(new Error("load rejected"));
          }
          if (options.failAt === "close-during-load") {
            destroyed = true;
            closeListener?.();
          }
          return Promise.resolve();
        },
        on: (_event: "closed", listener: () => void) => {
          if (options.failAt === "listener") {
            throw new Error("listener failed");
          }
          closeListener = listener;
          if (options.failAt === "close-during-listener") {
            destroyed = true;
            listener();
          }
          return () => {
            listenerDisposals += 1;
            if (listenerDisposalFailures > 0) {
              listenerDisposalFailures -= 1;
              if (options.listenerDisposalFailure !== undefined) {
                throw options.listenerDisposalFailure();
              }
              throw new Error("listener disposal failed");
            }
            closeListener = undefined;
          };
        },
        webContents: {
          onWillNavigate: (handler: (url: string) => boolean) => {
            if (options.failAt === "navigation") {
              throw new Error("navigation handler failed");
            }
            willNavigateHandler = handler;
            return () => {
              navigationListenerDisposals += 1;
              willNavigateHandler = undefined;
            };
          },
          setWindowOpenHandler: (handler: () => { action: "deny" }) => {
            if (options.failAt === "popup") {
              throw new Error("popup handler failed");
            }
            windowOpenHandler = handler;
          },
        },
        windowOptions,
      };
    },
    preloadPath: join(appRoot, "out", "preload", "index.mjs"),
    session,
  };

  return {
    dependencies,
    emitClosed(): void {
      destroyed = true;
      closeListener?.();
    },
    get closeListener() {
      return closeListener;
    },
    get created() {
      return created;
    },
    get destroyCalls() {
      return destroyCalls;
    },
    get destroyed() {
      return destroyed;
    },
    get listenerDisposals() {
      return listenerDisposals;
    },
    loaded,
    get navigationListenerDisposals() {
      return navigationListenerDisposals;
    },
    session,
    get windowOpenHandler() {
      return windowOpenHandler;
    },
    get willNavigateHandler() {
      return willNavigateHandler;
    },
  };
}

describe("main security policy", () => {
  it("retains authenticated project preview schemes in actual renderer meta CSP", async () => {
    const html = await readFile(new URL("../src/renderer/index.html", import.meta.url), "utf8");
    const policy = /content="([^"]+)"/u.exec(html)?.[1];
    expect(policy).toBeDefined();
    const directives = new Map(policy!.split(";").map(value => {
      const [name, ...sources] = value.trim().split(/\s+/u);
      return [name, sources] as const;
    }));
    const headers = new Map(contentSecurityPolicy.split(";").map(value => {
      const [name, ...sources] = value.trim().split(/\s+/u);
      return [name, sources] as const;
    }));
    expect(headers.get("img-src")).toContain("onepix-project:");
    expect(headers.get("media-src")).toContain("onepix-project:");
    for (const policy of [directives, headers]) {
      expect([...policy].filter(([, sources]) => sources.includes("blob:")).map(([name]) => name)).toEqual(["media-src"]);
    }
    expect(headers.get("connect-src")).toEqual(["'none'"]);
    expect(directives.get("img-src")).toContain("onepix-project:");
    expect(directives.get("media-src")).toContain("onepix-project:");
    expect(directives.get("connect-src")).toEqual(["'none'"]);
    expect(directives.get("script-src")).toEqual(["'self'"]);
    expect(directives.get("style-src")).toEqual(["'self'"]);
  });

  it("keeps the exact hardened web preferences and CSP", () => {
    expect(secureWebPreferences).toEqual({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    });
    expect(contentSecurityPolicy).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' onepix-media: onepix-project: onepix-resource: data:; media-src 'self' onepix-media: onepix-project: blob:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'",
    );
  });

  it("allows fullscreen only for the trusted main app document", () => {
    const session = new FakeSession();
    const dispose = installSessionPolicy(session);
    const decisions: boolean[] = [];

    expect(session.permissionCheckHandler?.(
      null,
      "fullscreen",
      trustedAppOrigin,
      { isMainFrame: true, requestingUrl: trustedAppUrl },
    )).toBe(true);
    session.permissionRequestHandler?.(
      {},
      "fullscreen",
      (allowed) => decisions.push(allowed),
      { isMainFrame: true, requestingUrl: `${trustedAppUrl}#tasks` },
    );

    for (const [permission, origin, details] of [
      ["notifications", trustedAppOrigin, { isMainFrame: true, requestingUrl: trustedAppUrl }],
      ["fullscreen", "onepix://other", { isMainFrame: true, requestingUrl: "onepix://other/index.html" }],
      ["fullscreen", trustedAppOrigin, { isMainFrame: false, requestingUrl: trustedAppUrl }],
    ] as const) {
      expect(session.permissionCheckHandler?.(null, permission, origin, details)).toBe(false);
      session.permissionRequestHandler?.(
        {},
        permission,
        (allowed) => decisions.push(allowed),
        details,
      );
    }
    expect(decisions).toEqual([true, false, false, false]);

    dispose();
  });

  it.each(["history", "assets", "knowledge", "skills", "history?task=selected"])(
    "allows native media fullscreen on the trusted app's #%s route",
    (route) => {
      const session = new FakeSession();
      const dispose = installSessionPolicy(session);
      const details = { isMainFrame: true, requestingUrl: `${trustedAppUrl}#${route}` };
      expect(session.permissionCheckHandler?.({}, "fullscreen", trustedAppOrigin, details)).toBe(true);
      const decisions: boolean[] = [];
      session.permissionRequestHandler?.({}, "fullscreen", allowed => decisions.push(allowed), details);
      expect(decisions).toEqual([true]);
      dispose();
    },
  );

  it.each([
    "onepix://app/other.html#history",
    "onepix://app/index.html?foreign=true#history",
    "onepix://other/index.html#history",
    "https://app/index.html#history",
    "onepix://user@app/index.html#history",
    "onepix://app/index.html/extra#history",
  ])("does not grant fullscreen to a different document %s", (requestingUrl) => {
    const session = new FakeSession();
    const dispose = installSessionPolicy(session);
    const details = { isMainFrame: true, requestingUrl };
    expect(session.permissionCheckHandler?.({}, "fullscreen", trustedAppOrigin, details)).toBe(false);
    const decisions: boolean[] = [];
    session.permissionRequestHandler?.({}, "fullscreen", allowed => decisions.push(allowed), details);
    expect(decisions).toEqual([false]);
    dispose();
  });

  it("allows frame navigation only within the exact trusted app origin", () => {
    const session = new FakeSession();
    installSessionPolicy(session);

    for (const resourceType of ["mainFrame", "subFrame"]) {
      for (const url of [
        "onepix://app/index.html",
        "onepix://app/index.html#settings",
        "onepix://app/index.html#tasks",
      ]) {
        expect(session.beforeRequest?.({ resourceType, url })).toEqual({ cancel: false });
      }
      for (const url of [
        "onepix://other/index.html",
        "onepix://app:444/index.html",
        "onepix://user@app/index.html",
        "onepix://app.evil/index.html",
        "onepix://app/other.html",
        "onepix://app/index.html?debug=1",
        "onepix://app/index.html?",
        "onepix://app/index.html#other",
        "file:///tmp/index.html",
        "https://app/index.html",
      ]) {
        expect(session.beforeRequest?.({ resourceType, url })).toEqual({ cancel: true });
      }
    }
    expect(session.beforeRequest?.({ resourceType: "image", url: "https://cdn.invalid/logo.png" }))
      .toEqual({ cancel: false });
  });

  it("does not let a stale policy owner clear its replacement", () => {
    const session = new FakeSession();
    const disposeFirst = installSessionPolicy(session);
    const disposeSecond = installSessionPolicy(session);

    disposeFirst();

    expect(session.beforeRequest?.({
      resourceType: "mainFrame",
      url: "https://fixture.invalid",
    })).toEqual({ cancel: true });
    expect(session.headersReceived?.({ responseHeaders: {} })).toEqual({
      responseHeaders: {
        "Content-Security-Policy": [contentSecurityPolicy],
      },
    });
    expect(session.permissionCheckHandler?.(null, "camera", trustedAppOrigin)).toBe(false);
    const decisions: boolean[] = [];
    session.permissionRequestHandler?.({}, "camera", (allowed) => decisions.push(allowed));
    expect(decisions).toEqual([false]);

    disposeSecond();
    expect(session.beforeRequest).toBeUndefined();
    expect(session.headersReceived).toBeUndefined();
    expect(session.permissionCheckHandler).toBeUndefined();
    expect(session.permissionRequestHandler).toBeUndefined();
  });

  it("installs transactionally and rolls back successful steps in reverse order", () => {
    const session = new FakeSession();
    session.failInstallAt = "permissionRequest";

    expect(() => installSessionPolicy(session)).toThrow("Security policy installation failed");
    expect(session.installOrder).toEqual(["beforeRequest", "headers", "permissionCheck"]);
    expect(session.cleanupOrder).toEqual(["permissionCheck", "headers", "beforeRequest"]);
    expect(session.beforeRequest).toBeUndefined();
    expect(session.headersReceived).toBeUndefined();
    expect(session.permissionCheckHandler).toBeUndefined();
    expect(session.permissionRequestHandler).toBeUndefined();
  });

  it("retains failed cleanup work for an idempotent retry", () => {
    const session = new FakeSession();
    session.cleanupFailures.set("beforeRequest", 1);
    const dispose = installSessionPolicy(session);

    expect(dispose).toThrow("Security policy cleanup failed");
    expect(session.beforeRequest).toBeDefined();
    expect(session.headersReceived).toBeUndefined();
    expect(session.permissionCheckHandler).toBeUndefined();
    expect(session.permissionRequestHandler).toBeUndefined();

    expect(dispose).not.toThrow();
    expect(session.beforeRequest).toBeUndefined();
    expect(dispose).not.toThrow();
  });

  it("attaches the exact CSP without replacing unrelated response headers", () => {
    const session = new FakeSession();
    installSessionPolicy(session);

    expect(session.headersReceived?.({ responseHeaders: { "X-Frame-Options": ["DENY"] } }))
      .toEqual({
        responseHeaders: {
          "Content-Security-Policy": [contentSecurityPolicy],
          "X-Frame-Options": ["DENY"],
        },
      });
  });
});

describe("createMainWindow", () => {
  it("does not own the app-scoped session policy", async () => {
    const harness = createWindowHarness();
    const { session: _session, ...windowDependencies } = harness.dependencies;

    const controller = await createMainWindow(
      windowDependencies as Parameters<typeof createMainWindow>[0],
    );
    expect(harness.session.installOrder).toEqual([]);

    controller.dispose();
    expect(harness.session.cleanupOrder).toEqual([]);
  });

  it("validates the exact startup URL and app-root-anchored preload before creation", async () => {
    for (const appUrl of [
      "onepix://app/other.html",
      "onepix://other/index.html",
      "onepix://app:444/index.html",
      "file:///tmp/index.html",
    ]) {
      const harness = createWindowHarness();
      await expect(async () =>
        createMainWindow({ ...harness.dependencies, appUrl }),
      ).rejects.toThrow("Invalid application URL");
      expect(harness.created).toBe(0);
      expect(harness.session.beforeRequest).toBeUndefined();
    }

    const harness = createWindowHarness();
    await expect(async () =>
      createMainWindow({
        ...harness.dependencies,
        preloadPath: "/tmp/preload/index.mjs",
      }),
    ).rejects.toThrow("Invalid preload entry");
    expect(harness.created).toBe(0);
    expect(harness.session.beforeRequest).toBeUndefined();
  });

  it("returns ownership only after loading and disposes window resources idempotently", async () => {
    const harness = createWindowHarness();
    const controller = await createMainWindow(harness.dependencies);

    expect(harness.loaded).toEqual(["onepix://app/index.html"]);
    expect(harness.windowOpenHandler?.()).toEqual({ action: "deny" });
    expect(controller).toEqual({ dispose: expect.any(Function) });
    expect(controller).not.toHaveProperty("window");
    expect(harness.closeListener).toBeDefined();

    controller.dispose();
    controller.dispose();
    expect(harness.destroyCalls).toBe(1);
    expect(harness.listenerDisposals).toBe(1);
    expect(harness.session.beforeRequest).toBeUndefined();
  });

  it("blocks untrusted top-level navigation before the current document unloads", async () => {
    const harness = createWindowHarness();
    const controller = await createMainWindow(harness.dependencies);

    expect(harness.willNavigateHandler?.("onepix://app/index.html")).toBe(true);
    expect(harness.willNavigateHandler?.("onepix://app/index.html#settings")).toBe(true);
    expect(harness.willNavigateHandler?.("onepix://app/index.html#tasks")).toBe(true);
    for (const url of [
      "https://fixture.invalid/navigation-probe",
      "onepix://other/index.html",
      "onepix://app.evil/index.html",
      "onepix://app/other.html",
      "onepix://app/index.html?debug=1",
      "onepix://app/index.html#other",
      "file:///tmp/index.html",
    ]) {
      expect(harness.willNavigateHandler?.(url)).toBe(false);
    }

    controller.dispose();
    expect(harness.willNavigateHandler).toBeUndefined();
    expect(harness.navigationListenerDisposals).toBe(1);
  });

  it("cleans policy and window ownership at every construction boundary", async () => {
    for (const failAt of [
      "factory",
      "listener",
      "close-during-listener",
      "popup",
      "navigation",
      "load-sync",
      "load-reject",
      "close-during-load",
    ] as const) {
      const harness = createWindowHarness({ failAt });

      await expect(async () => createMainWindow(harness.dependencies)).rejects.toThrow();
      expect(harness.session.beforeRequest, failAt).toBeUndefined();
      expect(harness.session.permissionCheckHandler, failAt).toBeUndefined();
      expect(harness.closeListener, failAt).toBeUndefined();
      expect(harness.destroyed, failAt).toBe(failAt === "factory" ? false : true);
    }
  });

  it("cleans listeners and policy when Electron closes the window", async () => {
    const harness = createWindowHarness();
    const controller = await createMainWindow(harness.dependencies);

    harness.emitClosed();
    controller.dispose();

    expect(harness.destroyCalls).toBe(0);
    expect(harness.listenerDisposals).toBe(1);
    expect(harness.session.beforeRequest).toBeUndefined();
  });

  it("retains close-callback cleanup and blocks new construction until it succeeds", async () => {
    const owner = createWindowHarness({ listenerDisposalFailures: 3 });
    await createMainWindow(owner.dependencies);

    owner.emitClosed();
    expect(owner.closeListener).toBeDefined();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const blocked = createWindowHarness();
      await expect(async () => createMainWindow(blocked.dependencies)).rejects.toThrow(
        "Main window cleanup failed",
      );
      expect(blocked.created).toBe(0);
    }

    const recovered = createWindowHarness();
    const controller = await createMainWindow(recovered.dependencies);
    expect(owner.closeListener).toBeUndefined();
    expect(recovered.created).toBe(1);
    controller.dispose();
  });

  it("retains controller disposal cleanup in the construction barrier", async () => {
    const owner = createWindowHarness({ destroyFailures: 2 });
    const ownerController = await createMainWindow(owner.dependencies);

    expect(ownerController.dispose).toThrow("Main window cleanup failed");
    expect(owner.destroyed).toBe(false);
    const blocked = createWindowHarness();
    await expect(async () => createMainWindow(blocked.dependencies)).rejects.toThrow(
      "Main window cleanup failed",
    );
    expect(blocked.created).toBe(0);

    const recovered = createWindowHarness();
    const controller = await createMainWindow(recovered.dependencies);
    expect(owner.destroyed).toBe(true);
    expect(recovered.created).toBe(1);
    controller.dispose();
  });

  it("preserves the failed cleanup action and cause for diagnostics", async () => {
    const harness = createWindowHarness({ destroyFailures: 1 });
    const controller = await createMainWindow(harness.dependencies);
    let failure: unknown;

    try {
      controller.dispose();
    } catch (error) {
      failure = error;
    }

    expect(failure).toEqual(expect.objectContaining({
      cause: expect.objectContaining({ message: "destroy failed" }),
      message: "Main window cleanup failed: window",
    }));
    controller.dispose();
  });

  it("preserves a nullish first cleanup cause across later failures", async () => {
    const harness = createWindowHarness({
      destroyFailures: 1,
      listenerDisposalFailure: () => null,
      listenerDisposalFailures: 1,
    });
    const controller = await createMainWindow(harness.dependencies);
    let failure: unknown;

    try {
      controller.dispose();
    } catch (error) {
      failure = error;
    }

    expect(failure).toEqual(expect.objectContaining({
      cause: null,
      message: "Main window cleanup failed: closed-listener, window",
    }));
    controller.dispose();
  });

  it("retains and retries transient cleanup failures while construction unwinds", async () => {
    const windowFailure = createWindowHarness({ destroyFailures: 1, failAt: "load-reject" });
    await expect(async () => createMainWindow(windowFailure.dependencies)).rejects.toThrow(
      "load rejected",
    );
    expect(windowFailure.destroyCalls).toBe(2);
    expect(windowFailure.destroyed).toBe(true);

    const listenerFailure = createWindowHarness({
      failAt: "load-reject",
      listenerDisposalFailures: 1,
    });
    await expect(async () => createMainWindow(listenerFailure.dependencies)).rejects.toThrow(
      "load rejected",
    );
    expect(listenerFailure.closeListener).toBeUndefined();
    expect(listenerFailure.listenerDisposals).toBe(2);
  });
});

it("allows audio-only capture from the trusted main frame, never camera, subframes or a remote site", () => {
  const session=new FakeSession(), dispose=installSessionPolicy(session);
  const details={isMainFrame:true,requestingUrl:trustedAppUrl,mediaType:"audio",mediaTypes:["audio"]};
  expect(session.permissionCheckHandler?.({},"media",trustedAppOrigin,details)).toBe(true);
  expect(session.permissionCheckHandler?.({},"media","https://other.test",details)).toBe(false);
  const decisions:boolean[]=[];
  for (const overrides of [{},{mediaTypes:["audio","video"]},{mediaTypes:[]},{isMainFrame:false},{requestingUrl:"https://other.test/"}]) {
    session.permissionRequestHandler?.({},"media",value=>decisions.push(value),{...details,...overrides});
  }
  expect(decisions).toEqual([true,false,false,false,false]);
  dispose();
});

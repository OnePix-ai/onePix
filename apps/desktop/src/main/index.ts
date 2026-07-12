import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { join, normalize } from "node:path";

import {
  productIdentity,
  utilityCommandSchema,
  type UtilityCommand,
} from "@onepix/contracts";
import {
  BrowserWindow,
  app,
  dialog,
  ipcMain,
  net,
  protocol,
  session,
  utilityProcess,
  webFrameMain,
  type Session,
} from "electron";

import {
  createMainWindow,
  type BrowserWindowOptions,
  type MainWindowAdapter,
  type MainWindowController,
} from "./create-main-window.js";
import { DialogService } from "./dialog-service.js";
import {
  ElectronIpcMainAdapter,
  createElectronCurrentFrameResolver,
  createElectronSenderLifecycleAdapter,
} from "./electron-main-adapters.js";
import {
  forkElectronUtilityChild,
  type UtilityProcessForkAdapter,
} from "./electron-utility-child.js";
import {
  registerIpcHandlers,
  type IpcHandlerDependencies,
} from "./ipc-handlers.js";
import {
  canonicalizeProtocolRoot,
  registerProtocolHandlers,
  type ProtocolRegistration,
} from "./protocols.js";
import {
  trustedAppOrigin,
  trustedAppUrl,
  type SessionPolicyAdapter,
} from "./security-policy.js";
import { UtilitySupervisor } from "./utility-supervisor.js";
import { createLogger } from "../shared/logging.js";

const e2eMode = process.env.ONEPIX_E2E_TEST_MODE === "1";
const utilityCrashKey = Symbol.for("onepix.e2e.crash-utility.v1");

protocol.registerSchemesAsPrivileged([
  {
    privileges: { secure: true, standard: true },
    scheme: "onepix",
  },
  {
    privileges: { secure: true, standard: true, stream: true },
    scheme: "onepix-media",
  },
  {
    privileges: { secure: true, standard: true },
    scheme: "onepix-resource",
  },
]);

app.setName(productIdentity.name);
app.setAppUserModelId(productIdentity.appId);

const logger = createLogger(
  (record) => process.stderr.write(`${record}\n`),
  { clock: { now: () => new Date() }, process: "main" },
);

interface DesktopOwnership {
  ipc: ReturnType<typeof registerIpcHandlers> | undefined;
  protocols: ProtocolRegistration | undefined;
  supervisor: UtilitySupervisor | undefined;
  window: MainWindowController | undefined;
}

const ownership: DesktopOwnership = {
  ipc: undefined,
  protocols: undefined,
  supervisor: undefined,
  window: undefined,
};
let quitFinalized = false;
let shutdownPromise: Promise<void> | undefined;

app.on("before-quit", (event) => {
  if (quitFinalized) {
    return;
  }
  event.preventDefault();
  beginShutdownAndQuit();
});

app.on("window-all-closed", () => {
  app.quit();
});

void bootstrap().catch(() => {
  logger.error("desktop.bootstrap_failed");
  beginShutdownAndQuit();
});

async function bootstrap(): Promise<void> {
  await app.whenReady();

  const appRoot = normalize(app.getAppPath());
  const rendererRoot = await canonicalizeProtocolRoot(
    join(appRoot, "out", "renderer"),
  );
  ownership.protocols = registerProtocolHandlers({
    fetchFile: (url) => net.fetch(url),
    protocol: {
      handle: (scheme, handler) => {
        protocol.handle(scheme, (request) => handler({ url: request.url }));
      },
      unhandle: (scheme) => protocol.unhandle(scheme),
    },
    roots: {
      mediaRoots: new Map(),
      rendererRoot,
      resourceRoots: new Map(),
    },
  });

  const supervisor = new UtilitySupervisor({
    clock: { now: () => new Date() },
    createChild: () =>
      forkElectronUtilityChild(
        appRoot,
        utilityProcess as unknown as UtilityProcessForkAdapter,
      ),
    onInvalidMessage: () => logger.warn("utility.invalid_event"),
    timer: {
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
      setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    },
  });
  ownership.supervisor = supervisor;
  supervisor.start();
  if (supervisor.state === "failed") {
    throw new Error("Utility startup failed");
  }
  await waitForUtilityReady(supervisor, 5_000);

  if (e2eMode) {
    Object.defineProperty(app, utilityCrashKey, {
      configurable: true,
      value: () => supervisor.crashCurrentChild(),
    });
  }

  const ipcAdapter = new ElectronIpcMainAdapter(ipcMain);
  const ipcDependencies: IpcHandlerDependencies = {
    appOrigin: trustedAppOrigin,
    clock: { now: () => new Date() },
    dialogService: new DialogService(
      {
        showOpenDialog: async (options) =>
          dialog.showOpenDialog({ properties: [...options.properties] }),
      },
      {
        canonicalize: (path) => realpath(path),
        isFile: async (path) => (await stat(path)).isFile(),
      },
    ),
    frameResolver: createElectronCurrentFrameResolver(webFrameMain),
    ipcMain: ipcAdapter,
    nextRequestId,
    nextTaskId,
    senderLifecycle: createElectronSenderLifecycleAdapter(),
    settingsService: createMemorySettingsService(),
    utility: supervisor,
    utilityHealth: { isReady: () => supervisor.isReady() },
  };
  ownership.ipc = registerIpcHandlers(ipcDependencies);

  ownership.window = await createMainWindow({
    appRoot,
    appUrl: trustedAppUrl,
    createBrowserWindow: createElectronBrowserWindow,
    preloadPath: join(appRoot, "out", "preload", "index.mjs"),
    session: createElectronSessionAdapter(session.defaultSession),
  });
}

function beginShutdownAndQuit(): void {
  if (shutdownPromise !== undefined) {
    return;
  }
  shutdownPromise = shutdownDesktop();
  void shutdownPromise
    .catch(() => logger.error("desktop.shutdown_failed"))
    .finally(() => {
      if (quitFinalized) {
        return;
      }
      quitFinalized = true;
      app.quit();
    });
}

async function shutdownDesktop(): Promise<void> {
  Reflect.deleteProperty(app, utilityCrashKey);

  const ipc = ownership.ipc;
  ownership.ipc = undefined;
  try {
    ipc?.dispose();
  } catch {
    logger.error("desktop.ipc_cleanup_failed");
  }

  const supervisor = ownership.supervisor;
  ownership.supervisor = undefined;
  if (supervisor !== undefined) {
    try {
      await supervisor.shutdownGracefully(shutdownCommand());
    } catch {
      logger.error("desktop.utility_graceful_shutdown_failed");
    }
    supervisor.shutdown();
  }

  const protocols = ownership.protocols;
  ownership.protocols = undefined;
  try {
    protocols?.dispose();
  } catch {
    logger.error("desktop.protocol_cleanup_failed");
  }

  const window = ownership.window;
  ownership.window = undefined;
  try {
    window?.dispose();
  } catch {
    logger.error("desktop.window_cleanup_failed");
  }
}

function waitForUtilityReady(
  supervisor: UtilitySupervisor,
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let unsubscribe = (): void => undefined;
    const finish = (complete: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      unsubscribe();
      complete();
    };
    const timeout = setTimeout(() => {
      finish(() => reject(new Error("Utility readiness timed out")));
    }, timeoutMs);
    unsubscribe = supervisor.subscribe((event) => {
      if (event.type === "health.ready" || event.type === "health.pong") {
        finish(resolve);
      }
    });
    if (supervisor.isReady()) {
      finish(resolve);
    }
  });
}

function createElectronBrowserWindow(
  options: BrowserWindowOptions,
): MainWindowAdapter {
  let navigationRestorePending = false;
  const window = new BrowserWindow({
    autoHideMenuBar: true,
    backgroundColor: "#f5f7f8",
    height: 800,
    minHeight: 600,
    minWidth: 390,
    title: "onePix / 一素",
    webPreferences: options.webPreferences,
    width: 1280,
  });

  return {
    destroy: () => window.destroy(),
    isDestroyed: () => window.isDestroyed(),
    loadURL: async (url) => {
      await window.loadURL(url);
    },
    on: (_event, listener) => {
      window.on("closed", listener);
      return createEventDisposer(() => window.removeListener("closed", listener));
    },
    webContents: {
      onWillNavigate: (handler) => {
        const listener = (
          event: Electron.Event<Electron.WebContentsWillFrameNavigateEventParams>,
        ): void => {
          if (event.isMainFrame && !handler(event.url)) {
            event.preventDefault();
            if (!navigationRestorePending) {
              navigationRestorePending = true;
              setImmediate(() => {
                if (window.isDestroyed()) {
                  navigationRestorePending = false;
                  return;
                }
                void window.loadURL(trustedAppUrl).then(
                  () => {
                    navigationRestorePending = false;
                  },
                  () => {
                    navigationRestorePending = false;
                    logger.error("desktop.navigation_restore_failed");
                  },
                );
              });
            }
          }
        };
        window.webContents.on("will-frame-navigate", listener);
        return createEventDisposer(() =>
          window.webContents.removeListener("will-frame-navigate", listener),
        );
      },
      setWindowOpenHandler: (handler) => {
        window.webContents.setWindowOpenHandler(handler);
      },
    },
  };
}

function createElectronSessionAdapter(electronSession: Session): SessionPolicyAdapter {
  return {
    setPermissionCheckHandler(handler): void {
      electronSession.setPermissionCheckHandler(
        handler === null ? null : (...args) => handler(...args),
      );
    },
    setPermissionRequestHandler(handler): void {
      electronSession.setPermissionRequestHandler(
        handler === null
          ? null
          : (webContents, permission, callback) =>
              handler(webContents, permission, callback),
      );
    },
    webRequest: {
      onBeforeRequest(listener) {
        electronSession.webRequest.onBeforeRequest((details, callback) => {
          callback(
            listener({
              resourceType: details.resourceType,
              url: details.url,
            }),
          );
        });
        return createEventDisposer(() => {
          electronSession.webRequest.onBeforeRequest(null);
        });
      },
      onHeadersReceived(listener) {
        electronSession.webRequest.onHeadersReceived((details, callback) => {
          callback(
            listener({
              responseHeaders: details.responseHeaders ?? {},
            }),
          );
        });
        return createEventDisposer(() => {
          electronSession.webRequest.onHeadersReceived(null);
        });
      },
    },
  };
}

function createMemorySettingsService(): IpcHandlerDependencies["settingsService"] {
  let settings: Record<string, unknown> = {};
  return {
    get: async () => structuredClone(settings),
    update: async (value) => {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error("Invalid settings");
      }
      settings = structuredClone(value as Record<string, unknown>);
      return structuredClone(settings);
    },
  };
}

function createEventDisposer(dispose: () => void): () => void {
  let active = true;
  return () => {
    if (!active) {
      return;
    }
    dispose();
    active = false;
  };
}

function nextRequestId(): string {
  return `request_${randomUUID().replaceAll("-", "_")}`;
}

function nextTaskId(): string {
  return `task_${randomUUID().replaceAll("-", "_")}`;
}

function shutdownCommand(): UtilityCommand {
  return utilityCommandSchema.parse({
    request_id: nextRequestId(),
    schema_version: 1,
    timestamp: new Date().toISOString(),
    type: "utility.shutdown",
  });
}

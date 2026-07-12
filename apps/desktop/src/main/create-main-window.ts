import { isAbsolute, join, normalize } from "node:path";

import {
  installSessionPolicy,
  isTrustedNavigationUrl,
  secureWebPreferences,
  trustedAppUrl,
  type SessionPolicyAdapter,
} from "./security-policy.js";

type Dispose = () => void;

export interface BrowserWindowOptions {
  webPreferences: typeof secureWebPreferences & { preload: string };
}

export interface MainWindowAdapter {
  destroy(): void;
  isDestroyed(): boolean;
  loadURL(url: string): Promise<void>;
  on(event: "closed", listener: () => void): Dispose;
  readonly webContents: {
    onWillNavigate(handler: (url: string) => boolean): Dispose;
    setWindowOpenHandler(handler: () => { action: "deny" }): void;
  };
}

export interface CreateMainWindowDependencies {
  appRoot: string;
  appUrl: string;
  createBrowserWindow(options: BrowserWindowOptions): MainWindowAdapter;
  preloadPath: string;
  session: SessionPolicyAdapter;
}

export interface MainWindowController {
  dispose(): void;
}

class WindowCleanup {
  #actions: Dispose[] = [];
  #running = false;

  get hasPending(): boolean {
    return this.#actions.length > 0;
  }

  add(action: Dispose): void {
    this.#actions.unshift(action);
  }

  run(): void {
    if (this.#running || this.#actions.length === 0) {
      return;
    }
    this.#running = true;
    const failed: Dispose[] = [];
    try {
      for (const action of this.#actions) {
        try {
          action();
        } catch {
          failed.push(action);
        }
      }
      this.#actions = failed;
    } finally {
      this.#running = false;
    }
    if (failed.length > 0) {
      throw new Error("Main window cleanup failed");
    }
  }
}

const pendingConstructionCleanup = new Set<WindowCleanup>();

function runOrEnrollCleanup(cleanup: WindowCleanup): void {
  try {
    cleanup.run();
  } catch {
    if (cleanup.hasPending) {
      pendingConstructionCleanup.add(cleanup);
    }
    throw new Error("Main window cleanup failed");
  }
  pendingConstructionCleanup.delete(cleanup);
}

function retryPendingConstructionCleanup(): void {
  let failed = false;
  for (const cleanup of [...pendingConstructionCleanup]) {
    try {
      runOrEnrollCleanup(cleanup);
    } catch {
      failed = true;
    }
  }
  if (failed) {
    throw new Error("Main window cleanup failed");
  }
}

function validateStartup(dependencies: CreateMainWindowDependencies): void {
  if (dependencies.appUrl !== trustedAppUrl) {
    throw new Error("Invalid application URL");
  }
  if (!isAbsolute(dependencies.appRoot) || normalize(dependencies.appRoot) !== dependencies.appRoot) {
    throw new Error("Invalid application root");
  }
  const expectedPreload = join(dependencies.appRoot, "out", "preload", "index.mjs");
  if (dependencies.preloadPath !== expectedPreload) {
    throw new Error("Invalid preload entry");
  }
}

export async function createMainWindow(
  dependencies: CreateMainWindowDependencies,
): Promise<MainWindowController> {
  retryPendingConstructionCleanup();
  validateStartup(dependencies);
  const cleanup = new WindowCleanup();
  let window: MainWindowAdapter | undefined;
  let closed = false;

  try {
    cleanup.add(installSessionPolicy(dependencies.session));
    window = dependencies.createBrowserWindow({
      webPreferences: {
        ...secureWebPreferences,
        preload: dependencies.preloadPath,
      },
    });
    const ownedWindow = window;
    cleanup.add(() => {
      if (!ownedWindow.isDestroyed()) {
        ownedWindow.destroy();
      }
    });
    cleanup.add(
      window.on("closed", () => {
        closed = true;
        try {
          runOrEnrollCleanup(cleanup);
        } catch {
          // The construction barrier retains failed ownership before suppression.
        }
      }),
    );
    if (closed || window.isDestroyed()) {
      throw new Error("Main window closed during creation");
    }
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    cleanup.add(
      window.webContents.onWillNavigate((url) => isTrustedNavigationUrl(url)),
    );
    await window.loadURL(dependencies.appUrl);
    if (closed || window.isDestroyed()) {
      throw new Error("Main window closed during creation");
    }
  } catch (error) {
    try {
      runOrEnrollCleanup(cleanup);
    } catch {
      try {
        runOrEnrollCleanup(cleanup);
      } catch {
        // A later create attempt retries any cleanup that still cannot complete.
      }
    }
    throw error;
  }

  return { dispose: () => runOrEnrollCleanup(cleanup) };
}

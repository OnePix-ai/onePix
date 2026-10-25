import { isAbsolute, join, normalize } from "node:path";

import {
  isTrustedNavigationUrl,
  secureWebPreferences,
  trustedAppUrl,
} from "./security-policy.js";

type Dispose = () => void;

interface WindowCleanupAction {
  dispose: Dispose;
  label: string;
}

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
}

export interface MainWindowController {
  dispose(): void;
}

export class WindowCleanup {
  #actions: WindowCleanupAction[] = [];
  #running = false;

  get hasPending(): boolean {
    return this.#actions.length > 0;
  }

  add(label: string, dispose: Dispose): void {
    this.#actions.unshift({ dispose, label });
  }

  run(): void {
    if (this.#running || this.#actions.length === 0) {
      return;
    }
    this.#running = true;
    const failed: WindowCleanupAction[] = [];
    let firstFailure: unknown;
    try {
      for (const action of this.#actions) {
        try {
          action.dispose();
        } catch (error) {
          if (failed.length === 0) {
            firstFailure = error;
          }
          failed.push(action);
        }
      }
      this.#actions = failed;
    } finally {
      this.#running = false;
    }
    if (failed.length > 0) {
      throw new Error(
        `Main window cleanup failed: ${failed.map(({ label }) => label).join(", ")}`,
        { cause: firstFailure },
      );
    }
  }
}

const pendingConstructionCleanup = new Set<WindowCleanup>();

export function runOrEnrollCleanup(cleanup: WindowCleanup): void {
  try {
    cleanup.run();
  } catch (error) {
    if (cleanup.hasPending) {
      pendingConstructionCleanup.add(cleanup);
    }
    throw error;
  }
  pendingConstructionCleanup.delete(cleanup);
}

function retryPendingConstructionCleanup(): void {
  let failure: unknown;
  for (const cleanup of [...pendingConstructionCleanup]) {
    try {
      runOrEnrollCleanup(cleanup);
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure !== undefined) {
    throw failure;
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
    window = dependencies.createBrowserWindow({
      webPreferences: {
        ...secureWebPreferences,
        preload: dependencies.preloadPath,
      },
    });
    const ownedWindow = window;
    cleanup.add("window", () => {
      if (!ownedWindow.isDestroyed()) {
        ownedWindow.destroy();
      }
    });
    cleanup.add(
      "closed-listener",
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
      "navigation-listener",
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

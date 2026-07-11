import { basename, dirname, isAbsolute, normalize, sep } from "node:path";

import {
  installSessionPolicy,
  secureWebPreferences,
  type SessionPolicyAdapter,
} from "./security-policy.js";

export interface BrowserWindowOptions {
  webPreferences: typeof secureWebPreferences & { preload: string };
}

export interface MainWindowAdapter {
  loadURL(url: string): Promise<void>;
  on(event: "closed", listener: () => void): void;
  readonly webContents: {
    setWindowOpenHandler(handler: () => { action: "deny" }): void;
  };
}

export interface CreateMainWindowDependencies {
  appUrl: string;
  createBrowserWindow(options: BrowserWindowOptions): MainWindowAdapter;
  preloadPath: string;
  session: SessionPolicyAdapter;
}

export interface MainWindowController {
  dispose(): void;
}

function assertPreloadEntry(preloadPath: string): void {
  const normalized = normalize(preloadPath);
  const parts = preloadPath.split(/[\\/]+/u);
  if (
    !isAbsolute(preloadPath) ||
    normalized !== preloadPath ||
    parts.includes(".") ||
    parts.includes("..") ||
    basename(preloadPath) !== "index.mjs" ||
    basename(dirname(preloadPath)) !== "preload" ||
    preloadPath.includes(`..${sep}`)
  ) {
    throw new Error("Invalid preload entry");
  }
}

export function createMainWindow(dependencies: CreateMainWindowDependencies): MainWindowController {
  assertPreloadEntry(dependencies.preloadPath);
  const policy = installSessionPolicy(dependencies.session);
  let window: MainWindowAdapter;
  try {
    window = dependencies.createBrowserWindow({
      webPreferences: {
        ...secureWebPreferences,
        preload: dependencies.preloadPath,
      },
    });
  } catch (error) {
    policy();
    throw error;
  }
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  void window.loadURL(dependencies.appUrl).catch(() => undefined);

  let disposed = false;
  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    policy();
  };
  window.on("closed", dispose);

  return { dispose };
}

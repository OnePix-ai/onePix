import type {
  ResearchBrowserPage,
  ResearchBrowserPageFactory,
  ResearchBrowserPageOptions,
  ResearchBrowserRawSnapshot,
} from "./browser-research-host.js";
import { RESEARCH_EXTRACTION_SCRIPT } from "./browser-research-host.js";

type BeforeRequestListener = (
  details: { readonly url: string },
  callback: (result: { readonly cancel: boolean }) => void,
) => void;
type DownloadListener = (event: { preventDefault(): void }) => void;
type PermissionRequestHandler = (
  webContents: unknown,
  permission: string,
  callback: (allowed: boolean) => void,
) => void;
type NavigationListener = (event: { preventDefault(): void }) => void;

export interface ElectronResearchSessionLike {
  clearStorageData(): Promise<void>;
  on(event: "will-download", listener: DownloadListener): void;
  removeListener(event: "will-download", listener: DownloadListener): void;
  setPermissionCheckHandler(handler: ((...args: unknown[]) => boolean) | null): void;
  setPermissionRequestHandler(handler: PermissionRequestHandler | null): void;
  readonly webRequest: {
    onBeforeRequest(
      filter: { readonly urls: readonly string[] },
      listener: BeforeRequestListener | null,
    ): void;
  };
}

export interface ElectronResearchWebContentsLike {
  close(options: { readonly waitForBeforeUnload: false }): void;
  executeJavaScript(script: string, userGesture: boolean): Promise<unknown>;
  isDestroyed(): boolean;
  loadURL(url: string): Promise<void>;
  on(event: "will-navigate", listener: NavigationListener): void;
  removeListener(event: "will-navigate", listener: NavigationListener): void;
  setWindowOpenHandler(handler: () => { readonly action: "deny" }): void;
  stop(): void;
}

interface ElectronResearchViewLike {
  readonly webContents: ElectronResearchWebContentsLike;
}

export interface ElectronResearchBrowserRuntime {
  createView(options: {
    readonly webPreferences: ResearchBrowserPageOptions["webPreferences"] & {
      readonly session: ElectronResearchSessionLike;
    };
  }): ElectronResearchViewLike;
  sessionFromPartition(
    partition: string,
    options: { readonly cache: false },
  ): ElectronResearchSessionLike;
}

const allRequestFilter = Object.freeze({ urls: Object.freeze(["*://*/*"]) });

export class ElectronResearchBrowserPageFactory
implements ResearchBrowserPageFactory {
  readonly #runtime: ElectronResearchBrowserRuntime;

  constructor(runtime: ElectronResearchBrowserRuntime) {
    this.#runtime = runtime;
  }

  async create(options: ResearchBrowserPageOptions): Promise<ResearchBrowserPage> {
    if (
      options.partition.startsWith("persist:") ||
      !options.denyDownloads ||
      !options.denyPermissions ||
      !options.denyPopups
    ) {
      throw new Error("Unsafe browser research page options");
    }
    const researchSession = this.#runtime.sessionFromPartition(
      options.partition,
      { cache: false },
    );
    const beforeRequest: BeforeRequestListener = (details, callback) => {
      let completed = false;
      const finish = (cancel: boolean): void => {
        if (completed) return;
        completed = true;
        callback({ cancel });
      };
      void options.authorizeUrl(details.url)
        .then((allowed) => finish(!allowed))
        .catch(() => finish(true));
    };
    const denyDownload: DownloadListener = (event) => event.preventDefault();
    researchSession.webRequest.onBeforeRequest(allRequestFilter, beforeRequest);
    researchSession.setPermissionCheckHandler(() => false);
    researchSession.setPermissionRequestHandler(
      (_webContents, _permission, callback) => callback(false),
    );
    researchSession.on("will-download", denyDownload);

    let view: ElectronResearchViewLike;
    try {
      view = this.#runtime.createView({
        webPreferences: {
          ...options.webPreferences,
          session: researchSession,
        },
      });
    } catch (error) {
      uninstallSessionPolicy(researchSession, denyDownload);
      throw error;
    }
    const webContents = view.webContents;
    const denyNavigation: NavigationListener = (event) => event.preventDefault();
    webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    webContents.on("will-navigate", denyNavigation);
    let closed = false;

    return {
      close(): void {
        if (closed) return;
        closed = true;
        uninstallSessionPolicy(researchSession, denyDownload);
        if (!webContents.isDestroyed()) {
          webContents.removeListener("will-navigate", denyNavigation);
          webContents.close({ waitForBeforeUnload: false });
        }
        void researchSession.clearStorageData().catch(() => undefined);
      },
      async extract(script: string): Promise<ResearchBrowserRawSnapshot> {
        if (closed) throw new Error("Browser research page is closed");
        if (script !== RESEARCH_EXTRACTION_SCRIPT) {
          throw new Error("Browser research requires fixed extraction");
        }
        return await webContents.executeJavaScript(script, true) as ResearchBrowserRawSnapshot;
      },
      async load(url: string, signal: AbortSignal): Promise<void> {
        if (closed) throw new Error("Browser research page is closed");
        signal.throwIfAborted();
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const finish = (error?: unknown): void => {
            if (settled) return;
            settled = true;
            signal.removeEventListener("abort", abort);
            if (error === undefined) resolve();
            else reject(error);
          };
          const abort = (): void => {
            webContents.stop();
            finish(new DOMException("Browser research operation was cancelled", "AbortError"));
          };
          signal.addEventListener("abort", abort, { once: true });
          void webContents.loadURL(url).then(() => finish(), finish);
        });
      },
    };
  }
}

function uninstallSessionPolicy(
  researchSession: ElectronResearchSessionLike,
  denyDownload: DownloadListener,
): void {
  researchSession.webRequest.onBeforeRequest(allRequestFilter, null);
  researchSession.setPermissionCheckHandler(null);
  researchSession.setPermissionRequestHandler(null);
  researchSession.removeListener("will-download", denyDownload);
}

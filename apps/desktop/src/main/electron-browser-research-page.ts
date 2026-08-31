import type {
  ResearchBrowserPage,
  ResearchBrowserPageFactory,
  ResearchBrowserPageOptions,
  ResearchBrowserRawSnapshot,
} from "./browser-research-host.js";
import {
  RESEARCH_EXTRACTION_SCRIPT,
  RESEARCH_USER_ACTION_DETECTION_SOURCE,
} from "./browser-research-host.js";

export const RESEARCH_USER_ACTION_CHECK_SCRIPT = `(() => {
  ${RESEARCH_USER_ACTION_DETECTION_SOURCE}
  return onePixRequiresUserAction();
})()`;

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
type DidNavigateListener = (event: unknown, url: string) => void;
type PageTitleListener = (event: { preventDefault(): void }) => void;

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
  getURL(): string;
  isDestroyed(): boolean;
  loadURL(url: string): Promise<void>;
  on(event: "will-navigate", listener: NavigationListener): void;
  on(event: "did-navigate", listener: DidNavigateListener): void;
  on(event: "page-title-updated", listener: PageTitleListener): void;
  removeListener(event: "will-navigate", listener: NavigationListener): void;
  removeListener(event: "did-navigate", listener: DidNavigateListener): void;
  removeListener(event: "page-title-updated", listener: PageTitleListener): void;
  setWindowOpenHandler(handler: () => { readonly action: "deny" }): void;
  stop(): void;
}

interface ElectronResearchViewLike {
  hide?(): void;
  isDestroyed?(): boolean;
  setTitle?(title: string): void;
  show?(): void;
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
    let userActionActive = false;
    const denyNavigation: NavigationListener = (event) => {
      if (!userActionActive) event.preventDefault();
    };
    const setTrustedTitle = (url: string): void => {
      if (view.setTitle === undefined) return;
      view.setTitle(trustedLoginTitle(url));
    };
    const didNavigate: DidNavigateListener = (_event, url) => setTrustedTitle(url);
    const denyRemoteTitle: PageTitleListener = (event) => event.preventDefault();
    webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    webContents.on("will-navigate", denyNavigation);
    webContents.on("did-navigate", didNavigate);
    webContents.on("page-title-updated", denyRemoteTitle);
    let closed = false;

    return {
      async awaitUserAction(signal: AbortSignal): Promise<void> {
        if (
          closed ||
          view.show === undefined ||
          view.hide === undefined ||
          view.setTitle === undefined ||
          view.isDestroyed?.() === true
        ) throw new Error("Browser research user action interface is unavailable");
        signal.throwIfAborted();
        userActionActive = true;
        setTrustedTitle(webContents.getURL());
        view.show();
        const deadline = Date.now() + 5 * 60_000;
        try {
          while (Date.now() < deadline) {
            signal.throwIfAborted();
            const required = await webContents.executeJavaScript(
              RESEARCH_USER_ACTION_CHECK_SCRIPT,
              true,
            );
            if (required === false) return;
            if (required !== true) {
              throw new Error("Browser research user action state is invalid");
            }
            await waitForNextCheck(signal);
          }
          throw new Error("Browser research user action timed out");
        } finally {
          userActionActive = false;
          if (view.isDestroyed?.() !== true) view.hide();
        }
      },
      close(): void {
        if (closed) return;
        closed = true;
        uninstallSessionPolicy(researchSession, denyDownload);
        if (!webContents.isDestroyed()) {
          webContents.removeListener("will-navigate", denyNavigation);
          webContents.removeListener("did-navigate", didNavigate);
          webContents.removeListener("page-title-updated", denyRemoteTitle);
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

function trustedLoginTitle(value: string): string {
  let origin = "未知来源";
  try {
    const url = new URL(value);
    if (url.protocol === "https:") origin = url.host;
  } catch { /* retain the explicit unknown-origin label */ }
  return `onePix · 临时登录会话 · ${origin} · 完成后任务自动继续`;
}

function waitForNextCheck(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(finish, 500);
    const abort = (): void => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      reject(new DOMException("Browser research operation was cancelled", "AbortError"));
    };
    function finish(): void {
      signal.removeEventListener("abort", abort);
      resolve();
    }
    signal.addEventListener("abort", abort, { once: true });
  });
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

import type { BrowserWindow, Event } from "electron";
import { trustedAppUrl } from "./security-policy.js";

/** All completion paths, including cancellation, release the native waiters. */
export async function restoreTrustedDocument(window: BrowserWindow, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      window.webContents.removeListener("did-finish-load", didFinishLoad);
      window.webContents.removeListener("did-fail-load", didFailLoad);
      window.removeListener("closed", didClose);
      signal?.removeEventListener("abort", abort);
      if (error === undefined) resolve();
      else reject(error);
    };
    const failed = (error: unknown): void => finish(error instanceof Error ? error : new Error("Trusted navigation reload failed"));
    const didFinishLoad = (): void => {
      if (window.webContents.getURL() !== trustedAppUrl) {
        finish(new Error("Trusted navigation restored an unexpected URL"));
      } else finish();
    };
    const didFailLoad = (_event: Event, _code: number, _description: string, _url: string, isMainFrame: boolean): void => {
      if (isMainFrame) finish(new Error("Trusted navigation reload failed"));
    };
    const didClose = (): void => finish(new Error("Window closed during trusted reload"));
    const abort = (): void => {
      finish(new DOMException("Trusted navigation cancelled", "AbortError"));
      try { window.webContents.stop(); } catch { /* The renderer may have already exited. */ }
    };
    window.webContents.once("did-finish-load", didFinishLoad);
    window.webContents.on("did-fail-load", didFailLoad);
    window.once("closed", didClose);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    try {
      if (window.webContents.getURL() !== trustedAppUrl) {
        void window.loadURL(trustedAppUrl).catch(failed);
      } else window.webContents.reloadIgnoringCache();
    } catch (error) { failed(error); }
  });
}

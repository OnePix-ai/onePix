import { WindowCleanup, runOrEnrollCleanup, type MainWindowAdapter } from "./create-main-window.js";
import { createRendererRecoveryController } from "./renderer-recovery.js";
import { trustedAppUrl } from "./security-policy.js";

type Dispose = () => void;
export interface RecoverableWindow extends MainWindowAdapter {
  onRendererGone(listener: (reason: string, exitCode: number) => void): Dispose;
}
interface Dependencies<T extends RecoverableWindow> {
  createWindow(previous?: T): T;
  isShuttingDown(): boolean;
  chooseRecovery(window: T): Promise<"reload" | "close">;
  onRendererGone(reason: string, exitCode: number): void;
  onFailure(): void;
}
interface Entry<T> { window: T; cleanup: WindowCleanup; navigation?: Dispose | undefined }

/** Replace a dead WebContents rather than trusting Electron's detached frame
 * after reload. The stable adapter keeps cleanup ownership and one retry budget. */
export function createRecoverableMainWindowAdapter<T extends RecoverableWindow>(dependencies: Dependencies<T>): MainWindowAdapter {
  let disposed = false;
  let current: Entry<T>;
  let replacing: Entry<T> | undefined;
  let navigate: ((url: string) => boolean) | undefined;
  let open: (() => { action: "deny" }) | undefined;
  const closed = new Set<() => void>();
  let recovery: ReturnType<typeof createRendererRecoveryController> | undefined;
  const owned = new Set<Entry<T>>();
  let destroying = false;
  const reportFailure = () => { try { dependencies.onFailure(); } catch { /* Diagnostics do not own cleanup. */ } };
  const disposeEntry = (entry: Entry<T>) => {
    try { runOrEnrollCleanup(entry.cleanup); }
    finally { if (!entry.cleanup.hasPending) owned.delete(entry); }
  };
  const disposeObserved = (entry: Entry<T>) => { try { disposeEntry(entry); } catch { reportFailure(); } };
  const destroy = () => {
    if (destroying) return;
    destroying = true;
    disposed = true;
    recovery?.dispose();
    const failures: unknown[] = [];
    try {
      for (const entry of [...owned]) { try { disposeEntry(entry); } catch (error) { failures.push(error); } }
      for (const listener of [...closed]) {
        try { listener(); closed.delete(listener); } catch (error) { failures.push(error); }
      }
    } finally { destroying = false; }
    if (failures.length) throw new AggregateError(failures, "Main window replacement cleanup failed");
  };
  const createEntry = (previous?: T): Entry<T> => {
    // Retry retained teardown before creating another replacement window.
    for (const entry of [...owned]) if (entry !== current && entry !== replacing) disposeEntry(entry);
    const window = dependencies.createWindow(previous);
    const entry: Entry<T> = { window, cleanup: new WindowCleanup() };
    owned.add(entry);
    entry.cleanup.add("native-window", () => { if (!window.isDestroyed()) window.destroy(); });
    try {
      entry.cleanup.add("closed-listener", window.on("closed", () => {
        if (current === entry) { try { destroy(); } catch { reportFailure(); } }
      }));
      entry.cleanup.add("renderer-listener", window.onRendererGone((reason, exitCode) => {
        if (current !== entry || disposed || dependencies.isShuttingDown() || reason === "clean-exit") return;
        try { dependencies.onRendererGone(reason, exitCode); } catch { /* Observation cannot interrupt recovery. */ }
        recovery?.rendererGone(reason);
      }));
      entry.cleanup.add("navigation-listener", () => { entry.navigation?.(); entry.navigation = undefined; });
      if (open) window.webContents.setWindowOpenHandler(open);
      if (navigate) entry.navigation = window.webContents.onWillNavigate(navigate);
      return entry;
    } catch (error) { disposeObserved(entry); throw error; }
  };
  current = createEntry();
  recovery = createRendererRecoveryController({
    isAvailable: () => !disposed && !dependencies.isShuttingDown() && !current.window.isDestroyed(),
    onFailure: dependencies.onFailure,
    chooseRecovery: () => dependencies.chooseRecovery(current.window),
    close: destroy,
    reload: async signal => {
      signal.throwIfAborted();
      const previous = current;
      const candidate = createEntry(previous.window);
      current = candidate;
      replacing = previous;
      let rejectLoad: ((error: Error) => void) | undefined;
      const abort = () => {
        if (current === candidate) current = previous;
        disposeObserved(candidate);
        rejectLoad?.(new DOMException("Window replacement cancelled", "AbortError"));
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        if (signal.aborted) { abort(); signal.throwIfAborted(); }
        await new Promise<void>((resolve, reject) => {
          rejectLoad = reject;
          void candidate.window.loadURL(trustedAppUrl).then(resolve, reject);
        });
        signal.throwIfAborted();
        if (disposed || current !== candidate) throw new Error("renderer_replacement_cancelled");
        // The new native window is live before retiring the old one, so closing
        // the crashed window never triggers window-all-closed or task shutdown.
        disposeObserved(previous);
      } catch (error) {
        if (!disposed && current === candidate) current = previous;
        disposeObserved(candidate);
        throw error;
      } finally {
        rejectLoad = undefined;
        signal.removeEventListener("abort", abort);
        if (replacing === previous) replacing = undefined;
      }
    },
  });
  return {
    destroy,
    isDestroyed: () => disposed || current.window.isDestroyed(),
    loadURL: url => current.window.loadURL(url),
    on: (_event, listener) => { closed.add(listener); return () => { closed.delete(listener); }; },
    webContents: {
      setWindowOpenHandler: handler => { open = handler; current.window.webContents.setWindowOpenHandler(handler); },
      onWillNavigate: handler => {
        navigate = handler;
        current.navigation = current.window.webContents.onWillNavigate(handler);
        return () => { navigate = undefined; current.navigation?.(); current.navigation = undefined; recovery?.dispose(); };
      },
    },
  };
}

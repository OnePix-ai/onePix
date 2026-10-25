interface RendererRecoveryDependencies {
  isAvailable(): boolean;
  reload(signal: AbortSignal): Promise<void>;
  chooseRecovery(): Promise<"reload" | "close">;
  close(): void;
  onFailure(): void;
}

/** A dead renderer cannot render React's error boundary. Recover the UI only;
 * never replay task commands or automatically loop on a crashing document. */
export function createRendererRecoveryController(dependencies: RendererRecoveryDependencies) {
  let disposed = false;
  let automaticAttempted = false;
  let pending = false;
  let interruptReload: (() => void) | undefined;
  const active = () => !disposed && dependencies.isAvailable();
  const reportFailure = () => {
    try { dependencies.onFailure(); } catch { /* Diagnostics do not own recovery. */ }
  };
  const reload = () => new Promise<void>((resolve, reject) => {
    let settled = false;
    const cancellation = new AbortController();
    const finish = (failed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      interruptReload = undefined;
      if (failed) { cancellation.abort(); reject(new Error("renderer_reload_failed")); }
      else resolve();
    };
    const deadline = setTimeout(() => finish(true), 10_000);
    interruptReload = () => finish(true);
    void Promise.resolve().then(() => {
      if (!settled && active()) return dependencies.reload(cancellation.signal);
    }).then(() => finish(false), () => finish(true));
  });
  const recover = async (tryReload: boolean) => {
    while (active()) {
      if (tryReload) {
        try { await reload(); return; }
        catch { if (!active()) return; reportFailure(); }
      }
      let choice: "reload" | "close";
      try { choice = await dependencies.chooseRecovery(); }
      catch {
        if (active()) { reportFailure(); dependencies.close(); }
        return;
      }
      if (!active()) return;
      if (choice === "close") { dependencies.close(); return; }
      // Further attempts always require a native dialog choice.
      tryReload = true;
    }
  };
  return {
    rendererGone(reason: string): void {
      if (reason === "clean-exit" || !active()) return;
      if (pending) { interruptReload?.(); return; }
      pending = true;
      const automatic = !automaticAttempted;
      automaticAttempted = true;
      void recover(automatic).catch(() => { if (active()) reportFailure(); }).finally(() => { pending = false; });
    },
    dispose(): void {
      disposed = true;
      interruptReload?.();
    },
  };
}

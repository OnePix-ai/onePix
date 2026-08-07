type Dispose = () => void;

export interface NavigationRestoreDependencies {
  destroyWindow(): void;
  isWindowDestroyed(): boolean;
  loadTrustedUrl(): Promise<void>;
  onRestoreFailed(): void;
  onRestored(): void;
  schedule(callback: () => void): Dispose;
}

export interface NavigationRestoreController {
  dispose(): void;
  requestRestore(): void;
}

export function createNavigationRestoreController(
  dependencies: NavigationRestoreDependencies,
): NavigationRestoreController {
  let cancelScheduled: Dispose | undefined;
  let disposed = false;
  let failed = false;
  let pending = false;

  const failClosed = (): void => {
    if (disposed || failed) {
      return;
    }
    failed = true;
    pending = false;
    try {
      dependencies.onRestoreFailed();
    } catch {
      // Diagnostics cannot prevent the fail-closed window transition.
    }
    let destroyed = true;
    try {
      destroyed = dependencies.isWindowDestroyed();
    } catch {
      // A failed state probe is treated as already destroyed.
    }
    if (!destroyed) {
      try {
        dependencies.destroyWindow();
      } catch {
        // The controller remains permanently failed and cannot start a reload loop.
      }
    }
  };

  const startRestore = (): void => {
    cancelScheduled = undefined;
    if (disposed || failed || !pending) {
      return;
    }
    let operation: Promise<void>;
    try {
      operation = dependencies.loadTrustedUrl();
    } catch {
      failClosed();
      return;
    }
    void operation.then(
      () => {
        if (disposed || failed) {
          return;
        }
        pending = false;
        try {
          dependencies.onRestored();
        } catch {
          // Observation does not own navigation state.
        }
      },
      () => failClosed(),
    );
  };

  return {
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      pending = false;
      const cancel = cancelScheduled;
      cancelScheduled = undefined;
      try {
        cancel?.();
      } catch {
        // The scheduled callback rejects disposed ownership before doing work.
      }
    },
    requestRestore(): void {
      if (disposed || failed || pending) {
        return;
      }
      pending = true;
      let ranSynchronously = false;
      try {
        const cancel = dependencies.schedule(() => {
          ranSynchronously = true;
          startRestore();
        });
        if (!ranSynchronously) {
          cancelScheduled = cancel;
        }
      } catch {
        failClosed();
      }
    },
  };
}

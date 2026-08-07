import { describe, expect, it } from "vitest";

import { createNavigationRestoreController } from "../src/main/navigation-restore.js";

interface Deferred {
  promise: Promise<void>;
  reject(reason: unknown): void;
  resolve(): void;
}

function deferred(): Deferred {
  let reject!: (reason: unknown) => void;
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    reject = rejectPromise;
    resolve = resolvePromise;
  });
  return { promise, reject, resolve };
}

async function flushMicrotasks(): Promise<void> {
  for (let turn = 0; turn < 4; turn += 1) {
    await Promise.resolve();
  }
}

describe("createNavigationRestoreController", () => {
  it("coalesces blocked navigations until the trusted document is restored", async () => {
    const scheduled: Array<{ active: boolean; callback: () => void }> = [];
    const loads: Deferred[] = [];
    let restored = 0;
    const controller = createNavigationRestoreController({
      destroyWindow: () => undefined,
      isWindowDestroyed: () => false,
      loadTrustedUrl: () => {
        const load = deferred();
        loads.push(load);
        return load.promise;
      },
      onRestoreFailed: () => undefined,
      onRestored: () => {
        restored += 1;
      },
      schedule: (callback) => {
        const entry = { active: true, callback };
        scheduled.push(entry);
        return () => {
          entry.active = false;
        };
      },
    });

    controller.requestRestore();
    controller.requestRestore();
    expect(scheduled).toHaveLength(1);
    scheduled[0]?.callback();
    expect(loads).toHaveLength(1);

    loads[0]?.resolve();
    await flushMicrotasks();
    expect(restored).toBe(1);

    controller.requestRestore();
    expect(scheduled).toHaveLength(2);
    controller.dispose();
    expect(scheduled[1]?.active).toBe(false);
  });

  it("fails closed once when trusted restoration rejects", async () => {
    const scheduled: Array<() => void> = [];
    const load = deferred();
    let destroyed = false;
    let destroyCalls = 0;
    let failures = 0;
    const controller = createNavigationRestoreController({
      destroyWindow: () => {
        destroyCalls += 1;
        destroyed = true;
      },
      isWindowDestroyed: () => destroyed,
      loadTrustedUrl: () => load.promise,
      onRestoreFailed: () => {
        failures += 1;
      },
      onRestored: () => undefined,
      schedule: (callback) => {
        scheduled.push(callback);
        return () => undefined;
      },
    });

    controller.requestRestore();
    scheduled[0]?.();
    load.reject(new Error("trusted load failed"));
    await flushMicrotasks();

    expect(failures).toBe(1);
    expect(destroyCalls).toBe(1);
    controller.requestRestore();
    expect(scheduled).toHaveLength(1);
  });
});

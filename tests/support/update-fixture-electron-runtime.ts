import { readFile } from "node:fs/promises";

import type { UpdateStatusV1 } from "@onepix/contracts";

import { UpdateCoordinator } from
  "../../apps/desktop/src/main/update-coordinator.js";
import { LoopbackUpdateFixtureAdapter } from "./update-fixture-server.js";

export interface UpdateFixtureElectronRuntimeOptions {
  readonly certificatePath: string;
  readonly downloadDirectory: string;
  readonly origin: string;
}

export interface UpdateFixtureElectronRuntime {
  check(): Promise<UpdateStatusV1>;
  dismissReminder(): UpdateStatusV1;
  dispose(): Promise<void>;
  download(): Promise<UpdateStatusV1>;
  get(): UpdateStatusV1;
  restartAndInstall(): Promise<UpdateStatusV1>;
  setActive(active: boolean): void;
  snapshot(): Readonly<Record<string, unknown>>;
  subscribe(listener: (status: UpdateStatusV1) => void): () => void;
}

export async function createUpdateFixtureElectronRuntime(
  options: UpdateFixtureElectronRuntimeOptions,
): Promise<UpdateFixtureElectronRuntime> {
  const certificate = await readFile(options.certificatePath, "utf8");
  const adapter = new LoopbackUpdateFixtureAdapter({
    certificate,
    downloadDirectory: options.downloadDirectory,
    origin: options.origin,
  });
  let active = false;
  const errors: Array<Readonly<Record<string, unknown>>> = [];
  const coordinator = new UpdateCoordinator({
    activity: { isActive: () => active },
    adapter,
    channel: "stable",
    currentVersion: "0.1.0",
    logger: {
      error: (event, details) => errors.push(Object.freeze({ event, ...details })),
    },
  });
  let disposed = false;

  return Object.freeze({
    check: () => coordinator.check(),
    dismissReminder: () => coordinator.dismissReminder(),
    async dispose() {
      if (disposed) return;
      disposed = true;
      await coordinator.dispose();
    },
    download: () => coordinator.download(),
    get: () => coordinator.get(),
    restartAndInstall: () => coordinator.restartAndInstall(),
    setActive(next: boolean) {
      if (typeof next !== "boolean") {
        throw new TypeError("Update fixture activity must be boolean");
      }
      active = next;
    },
    snapshot: () => Object.freeze({
      active,
      ...adapter.snapshot(),
      errors: errors.map((entry) => ({ ...entry })),
      status: coordinator.get(),
    }),
    subscribe: (listener: (status: UpdateStatusV1) => void) =>
      coordinator.subscribe(listener),
  });
}

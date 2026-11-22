import {
  ipcChannels,
  ipcContract,
  type IpcRequest,
  type UpdateStatusV1,
} from "@onepix/contracts";

import type { IpcRendererPort } from "./ipc-renderer-port.js";

type UpdateCommandChannel =
  | typeof ipcChannels.updatesCheck
  | typeof ipcChannels.updatesDismissReminder
  | typeof ipcChannels.updatesDownload
  | typeof ipcChannels.updatesGet
  | typeof ipcChannels.updatesRestartAndInstall;
type UpdateListener = (status: UpdateStatusV1) => void;

export type UpdateInvoker = (
  channel: UpdateCommandChannel,
  request: IpcRequest<UpdateCommandChannel>,
) => Promise<UpdateStatusV1>;

export interface UpdatesApi {
  get(): Promise<UpdateStatusV1>;
  check(): Promise<UpdateStatusV1>;
  dismissReminder(): Promise<UpdateStatusV1>;
  download(): Promise<UpdateStatusV1>;
  restartAndInstall(): Promise<UpdateStatusV1>;
  subscribe(listener: UpdateListener): () => void;
}

function parseStatus(value: unknown): UpdateStatusV1 | undefined {
  try {
    const result = ipcContract[ipcChannels.updatesStatus].event.safeParse(value);
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

const ignoreThenSettlement = (): void => undefined;

function observeThenableOnce(value: unknown): unknown {
  if (
    value === null ||
    (typeof value !== "object" && typeof value !== "function")
  ) {
    return undefined;
  }
  let then: unknown;
  try {
    then = Reflect.get(value, "then");
  } catch {
    return undefined;
  }
  if (typeof then !== "function") return undefined;
  try {
    return Reflect.apply(then, value, [
      ignoreThenSettlement,
      ignoreThenSettlement,
    ]);
  } catch {
    return undefined;
  }
}

function notifyListener(listener: UpdateListener, status: UpdateStatusV1): void {
  let result: unknown;
  try {
    result = (listener as (value: UpdateStatusV1) => unknown)(status);
  } catch {
    return;
  }
  const directThenReturn = observeThenableOnce(result);
  observeThenableOnce(directThenReturn);
}

export function createUpdatesApi(
  port: Pick<IpcRendererPort, "onTeardown" | "subscribe">,
  invoke: UpdateInvoker,
): UpdatesApi {
  const listeners = new Map<UpdateListener, number>();
  let disposeNative: (() => void) | undefined;
  let disposeTeardown: (() => void) | undefined;

  const release = (): void => {
    listeners.clear();
    const native = disposeNative;
    const teardown = disposeTeardown;
    disposeNative = undefined;
    disposeTeardown = undefined;
    try {
      native?.();
    } catch {
      // Ownership is already cleared, so native cleanup remains idempotent.
    }
    try {
      teardown?.();
    } catch {
      // Renderer teardown must not surface native lifecycle failures.
    }
  };

  const receive = (value: unknown): void => {
    const status = parseStatus(value);
    if (status === undefined) return;
    for (const listener of [...listeners.keys()]) {
      notifyListener(listener, status);
    }
  };

  const ensureNativeSubscription = (): void => {
    if (disposeNative !== undefined) return;
    let native: (() => void) | undefined;
    try {
      native = port.subscribe(ipcChannels.updatesStatus, receive);
      if (typeof native !== "function") {
        throw new TypeError("Update subscription is unavailable");
      }
      disposeNative = native;
      const teardown = port.onTeardown?.(release);
      if (teardown !== undefined && typeof teardown !== "function") {
        throw new TypeError("Update lifecycle subscription is unavailable");
      }
      disposeTeardown = teardown;
    } catch {
      try {
        native?.();
      } catch {
        // Failed registration still relinquishes any partial ownership.
      }
      disposeNative = undefined;
      disposeTeardown = undefined;
      throw new TypeError("Update subscription is unavailable");
    }
  };

  const subscribe = (listener: UpdateListener): (() => void) => {
    if (typeof listener !== "function") {
      throw new TypeError("Update listener is invalid");
    }
    listeners.set(listener, (listeners.get(listener) ?? 0) + 1);
    try {
      ensureNativeSubscription();
    } catch (error) {
      listeners.delete(listener);
      throw error;
    }
    let owned = true;
    return () => {
      if (!owned) return;
      owned = false;
      const owners = listeners.get(listener);
      if (owners === undefined) return;
      if (owners === 1) listeners.delete(listener);
      else listeners.set(listener, owners - 1);
      if (listeners.size === 0) release();
    };
  };

  return Object.freeze({
    get: () => invoke(ipcChannels.updatesGet, {}),
    check: () => invoke(ipcChannels.updatesCheck, {}),
    dismissReminder: () => invoke(ipcChannels.updatesDismissReminder, {}),
    download: () => invoke(ipcChannels.updatesDownload, {}),
    restartAndInstall: () =>
      invoke(ipcChannels.updatesRestartAndInstall, {}),
    subscribe,
  });
}

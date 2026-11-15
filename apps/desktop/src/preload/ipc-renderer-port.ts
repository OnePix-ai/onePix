import type { IpcRenderer } from "electron";

import { ipcChannels, type IpcChannel } from "@onepix/contracts";

export type IpcEventChannel =
  | typeof ipcChannels.workspaceFilesChanged
  | typeof ipcChannels.agentSubscribe
  | typeof ipcChannels.batchSubscribe
  | typeof ipcChannels.taskSessionActivity
  | typeof ipcChannels.taskSessionSubscribe
  | typeof ipcChannels.taskSubscribe
  | typeof ipcChannels.updatesStatus;

export interface IpcRendererPort {
  invoke(channel: IpcChannel, request: unknown): Promise<unknown>;
  onTeardown?(listener: () => void): () => void;
  subscribe(
    channel: IpcEventChannel,
    listener: (value: unknown) => void,
  ): () => void;
}

interface RendererLifecycleTarget {
  addEventListener(type: "pagehide" | "unload", listener: () => void): void;
  removeEventListener(type: "pagehide" | "unload", listener: () => void): void;
}

export function createElectronIpcRendererPort(
  renderer: Pick<IpcRenderer, "invoke" | "on" | "removeListener">,
  lifecycle: RendererLifecycleTarget,
): IpcRendererPort {
  return Object.freeze({
    invoke: (channel: IpcChannel, request: unknown) =>
      renderer.invoke(channel, request),
    onTeardown: (listener: () => void) => {
      let active = true;
      const dispose = (): void => {
        if (!active) return;
        active = false;
        lifecycle.removeEventListener("pagehide", receive);
        lifecycle.removeEventListener("unload", receive);
      };
      const receive = (): void => {
        if (!active) return;
        dispose();
        listener();
      };
      lifecycle.addEventListener("pagehide", receive);
      lifecycle.addEventListener("unload", receive);
      return dispose;
    },
    subscribe: (channel: IpcEventChannel, listener: (value: unknown) => void) => {
      const receive = (_event: unknown, value: unknown): void => listener(value);
      renderer.on(channel, receive);
      return () => renderer.removeListener(channel, receive);
    },
  });
}

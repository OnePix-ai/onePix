import { ipcContract, type IpcChannel } from "@onepix/contracts";
import type { WebFrameMain } from "electron";

import type {
  IpcHandler,
  IpcInvokeEvent,
  IpcMainAdapter,
  IpcSender,
  SenderLifecycleAdapter,
} from "./ipc-handlers.js";
import type { CurrentFrameResolver, ResolvedFrame } from "./sender-policy.js";

export type ElectronInvokeHandler = (
  event: IpcInvokeEvent,
  request: unknown,
) => Promise<unknown>;

export interface ElectronIpcMainPort {
  handle(channel: string, handler: ElectronInvokeHandler): void;
}

export interface ElectronWebFrameMainPort {
  fromFrameToken(processId: number, frameToken: string): WebFrameMain | null;
}

export class ElectronIpcMainAdapter implements IpcMainAdapter {
  readonly #ipcMain: ElectronIpcMainPort;
  readonly #logical = new Map<string, IpcHandler>();
  readonly #routers = new Map<string, ElectronInvokeHandler>();

  constructor(ipcMain: ElectronIpcMainPort) {
    this.#ipcMain = ipcMain;
  }

  exchangeHandler(
    channel: string,
    expected: IpcHandler | undefined,
    replacement: IpcHandler | undefined,
  ): boolean {
    if (!isIpcChannel(channel)) {
      throw new Error("Unknown IPC channel");
    }
    if (this.#logical.get(channel) !== expected) {
      return false;
    }
    this.#ensureStableRouter(channel);
    if (replacement === undefined) {
      this.#logical.delete(channel);
    } else {
      this.#logical.set(channel, replacement);
    }
    return true;
  }

  #ensureStableRouter(channel: IpcChannel): void {
    if (this.#routers.has(channel)) {
      return;
    }
    const router: ElectronInvokeHandler = async (event, request) => {
      const handler = this.#logical.get(channel);
      if (handler !== undefined) return handler(event, request);
      const typed = ipcContract[channel].response.safeParse({
        error: { code: "unavailable", retryable: true }, ok: false,
      });
      if (typed.success) return typed.data;
      return ipcContract[channel].response.parse({
        error: { code: "DESKTOP_FOUNDATION_IPC_UNAVAILABLE", message: "Service unavailable" },
        ok: false,
      });
    };
    this.#ipcMain.handle(channel, router);
    this.#routers.set(channel, router);
  }
}

export function createElectronCurrentFrameResolver(
  webFrameMain: ElectronWebFrameMainPort,
): CurrentFrameResolver {
  return {
    resolveCurrent(eventFrame: unknown): ResolvedFrame | undefined {
      try {
        const candidate = eventFrame as { frameToken?: unknown; processId?: unknown };
        const processId = candidate.processId;
        const frameToken = candidate.frameToken;
        if (
          !Number.isSafeInteger(processId) ||
          (processId as number) <= 0 ||
          typeof frameToken !== "string" ||
          frameToken.length === 0
        ) {
          return undefined;
        }
        const current = webFrameMain.fromFrameToken(processId as number, frameToken);
        if (current === null) {
          return undefined;
        }
        const prototype = Object.getPrototypeOf(current) as object | null;
        const constructor =
          prototype === null
            ? undefined
            : Object.getOwnPropertyDescriptor(prototype, "constructor")?.value;
        if (typeof constructor !== "function" || !(eventFrame instanceof constructor)) {
          return undefined;
        }
        return current as WebFrameMain & ResolvedFrame;
      } catch {
        return undefined;
      }
    },
  };
}

interface ElectronSender extends IpcSender {
  isDestroyed(): boolean;
  on(event: "did-navigate", listener: () => void): unknown;
  once(event: "destroyed", listener: () => void): unknown;
  removeListener(
    event: "destroyed" | "did-navigate",
    listener: () => void,
  ): unknown;
}

export function createElectronSenderLifecycleAdapter(): SenderLifecycleAdapter {
  return {
    isDestroyed(sender): boolean {
      try {
        return (sender as ElectronSender).isDestroyed();
      } catch {
        return true;
      }
    },
    onDestroyed(sender, listener): () => void {
      const webContents = sender as ElectronSender;
      webContents.once("destroyed", listener);
      return idempotentListenerDisposer(webContents, "destroyed", listener);
    },
    onNavigated(sender, listener): () => void {
      const webContents = sender as ElectronSender;
      // Only navigation of the trusted main document ends its IPC subscriptions.
      // A sandboxed HTML preview emits did-frame-navigate for its blank subframe.
      webContents.on("did-navigate", listener);
      return idempotentListenerDisposer(webContents, "did-navigate", listener);
    },
  };
}

function idempotentListenerDisposer(
  sender: ElectronSender,
  event: "destroyed" | "did-navigate",
  listener: () => void,
): () => void {
  let active = true;
  return () => {
    if (!active) {
      return;
    }
    sender.removeListener(event, listener);
    active = false;
  };
}

function isIpcChannel(channel: string): channel is IpcChannel {
  return Object.hasOwn(ipcContract, channel);
}

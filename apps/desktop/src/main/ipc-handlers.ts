import {
  ipcChannels,
  ipcContract,
  utilityEventSchema,
  type IpcChannel,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";

import { isTrustedSender } from "./sender-policy.js";

export interface IpcInvokeEvent {
  readonly sender?: {
    send(channel: string, value: unknown): void;
  };
  readonly senderFrame?: unknown;
}

export type IpcHandler = (event: IpcInvokeEvent, request: unknown) => Promise<unknown>;

export interface IpcMainAdapter {
  handle(channel: string, listener: IpcHandler): void;
  removeHandler(channel: string): void;
}

export interface IpcHandlerDependencies {
  appOrigin: string;
  clock: { now(): Date };
  dialogService: { selectFiles(): Promise<string[]> };
  ipcMain: IpcMainAdapter;
  nextRequestId(): string;
  nextTaskId(): string;
  settingsService: {
    get(): Promise<unknown>;
    update(settings: unknown): Promise<unknown>;
  };
  utility: {
    request(command: UtilityCommand): void;
    subscribe(listener: (event: UtilityEvent) => void): () => void;
  };
  utilityHealth: { isReady(): boolean };
}

interface Registration {
  dispose(): void;
}

class IpcFailure extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const registrations = new WeakMap<IpcMainAdapter, Registration>();

function failure(channel: IpcChannel, code: string, message: string): unknown {
  return ipcContract[channel].response.parse({
    error: { code, message },
    ok: false,
  });
}

function parseRequest(channel: IpcChannel, request: unknown):
  | { success: true; value: unknown }
  | { success: false } {
  try {
    const parsed = ipcContract[channel].request.safeParse(request);
    return parsed.success ? { success: true, value: parsed.data } : { success: false };
  } catch {
    return { success: false };
  }
}

function response(channel: IpcChannel, value: unknown): unknown {
  try {
    const parsed = ipcContract[channel].response.safeParse({ ok: true, value });
    return parsed.success
      ? parsed.data
      : failure(channel, "M1_IPC_INVALID_RESPONSE", "Request failed");
  } catch {
    return failure(channel, "M1_IPC_INVALID_RESPONSE", "Request failed");
  }
}

function requireUtilityHealth(dependencies: IpcHandlerDependencies): void {
  if (!dependencies.utilityHealth.isReady()) {
    throw new IpcFailure("M1_UTILITY_NOT_READY", "Service unavailable");
  }
}

function commandMetadata(dependencies: IpcHandlerDependencies) {
  return {
    request_id: dependencies.nextRequestId(),
    schema_version: 1 as const,
    timestamp: dependencies.clock.now().toISOString(),
  };
}

async function dispatch(
  channel: IpcChannel,
  request: unknown,
  event: IpcInvokeEvent,
  dependencies: IpcHandlerDependencies,
  subscriptions: Set<() => void>,
): Promise<unknown> {
  switch (channel) {
    case ipcChannels.dialogSelectFiles:
      return { paths: await dependencies.dialogService.selectFiles() };
    case ipcChannels.healthGet:
      return {};
    case ipcChannels.settingsGet:
      return { settings: await dependencies.settingsService.get() };
    case ipcChannels.settingsUpdate:
      return {
        settings: await dependencies.settingsService.update(
          (request as { settings: unknown }).settings,
        ),
      };
    case ipcChannels.taskStart: {
      requireUtilityHealth(dependencies);
      const taskId = dependencies.nextTaskId();
      dependencies.utility.request({
        ...commandMetadata(dependencies),
        input: (request as { input: Record<string, unknown> }).input,
        task_id: taskId,
        type: "task.start",
      } as UtilityCommand);
      return { task_id: taskId };
    }
    case ipcChannels.taskCancel:
    case ipcChannels.taskResume: {
      requireUtilityHealth(dependencies);
      const taskId = (request as { task_id: string }).task_id;
      dependencies.utility.request({
        ...commandMetadata(dependencies),
        task_id: taskId,
        type: channel === ipcChannels.taskCancel ? "task.cancel" : "task.resume",
      } as UtilityCommand);
      return { task_id: taskId };
    }
    case ipcChannels.taskSubscribe: {
      requireUtilityHealth(dependencies);
      const taskId = (request as { task_id: string }).task_id;
      const sender = event.sender;
      if (sender === undefined) {
        throw new IpcFailure("M1_IPC_UNTRUSTED_SENDER", "Untrusted sender");
      }
      const unsubscribe = dependencies.utility.subscribe((utilityEvent) => {
        if (
          utilityEvent.type !== "task.event" ||
          utilityEvent.task_id !== taskId ||
          !isTrustedSender(event.senderFrame, dependencies.appOrigin)
        ) {
          return;
        }
        const value = { event: utilityEvent.event, task_id: utilityEvent.task_id };
        const eventSchema = ipcContract[ipcChannels.taskSubscribe].event;
        if (
          eventSchema === undefined ||
          !eventSchema.safeParse(value).success ||
          !utilityEventSchema.safeParse(utilityEvent).success
        ) {
          return;
        }
        try {
          sender.send(ipcChannels.taskSubscribe, value);
        } catch {
          // Event delivery failures must not affect other subscriptions.
        }
      });
      subscriptions.add(unsubscribe);
      return { task_id: taskId };
    }
  }
}

export function registerIpcHandlers(dependencies: IpcHandlerDependencies): { dispose(): void } {
  registrations.get(dependencies.ipcMain)?.dispose();
  const subscriptions = new Set<() => void>();
  let disposed = false;

  const registration: Registration = {
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      for (const unsubscribe of subscriptions) {
        try {
          unsubscribe();
        } catch {
          // A stale subscription is isolated from IPC handler cleanup.
        }
      }
      subscriptions.clear();
      for (const channel of Object.keys(ipcContract) as IpcChannel[]) {
        try {
          dependencies.ipcMain.removeHandler(channel);
        } catch {
          // Repeated Electron cleanup is best-effort and remains idempotent.
        }
      }
      if (registrations.get(dependencies.ipcMain) === registration) {
        registrations.delete(dependencies.ipcMain);
      }
    },
  };

  try {
    for (const channel of Object.keys(ipcContract) as IpcChannel[]) {
      dependencies.ipcMain.handle(channel, async (event, request) => {
        if (!isTrustedSender(event.senderFrame, dependencies.appOrigin)) {
          return failure(channel, "M1_IPC_UNTRUSTED_SENDER", "Untrusted sender");
        }
        const parsedRequest = parseRequest(channel, request);
        if (!parsedRequest.success) {
          return failure(channel, "M1_IPC_INVALID_REQUEST", "Invalid request");
        }
        try {
          return response(
            channel,
            await dispatch(channel, parsedRequest.value, event, dependencies, subscriptions),
          );
        } catch (error) {
          if (error instanceof IpcFailure) {
            return failure(channel, error.code, error.message);
          }
          return failure(channel, "M1_IPC_INTERNAL", "Request failed");
        }
      });
    }
  } catch (error) {
    registration.dispose();
    throw error;
  }
  registrations.set(dependencies.ipcMain, registration);
  return registration;
}

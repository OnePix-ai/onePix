import {
  ipcChannels,
  ipcContract,
  type IpcChannel,
  type IpcRequest,
  type IpcResponse,
} from "@onepix/contracts";

type IpcSuccessValue<Channel extends IpcChannel> = Extract<
  IpcResponse<Channel>,
  { ok: true }
>["value"];

type TaskEventEnvelope = ReturnType<
  NonNullable<(typeof ipcContract)[typeof ipcChannels.taskSubscribe]["event"]>["parse"]
>;

export type TaskEvent = TaskEventEnvelope["event"];

export interface IpcRendererPort {
  invoke(channel: IpcChannel, request: unknown): Promise<unknown>;
  subscribe(
    channel: typeof ipcChannels.taskSubscribe,
    listener: (value: unknown) => void,
  ): () => void;
}

export interface OnePixApi {
  health: {
    get(): Promise<IpcSuccessValue<typeof ipcChannels.healthGet>>;
  };
  task: {
    start(
      input: IpcRequest<typeof ipcChannels.taskStart>["input"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.taskStart>>;
    cancel(
      taskId: IpcRequest<typeof ipcChannels.taskCancel>["task_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.taskCancel>>;
    resume(
      taskId: IpcRequest<typeof ipcChannels.taskResume>["task_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.taskResume>>;
    subscribe(
      taskId: IpcRequest<typeof ipcChannels.taskSubscribe>["task_id"],
      listener: (event: TaskEvent) => void,
    ): Promise<() => void>;
  };
  settings: {
    get(): Promise<IpcSuccessValue<typeof ipcChannels.settingsGet>["settings"]>;
    update(
      settings: IpcRequest<typeof ipcChannels.settingsUpdate>["settings"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.settingsUpdate>["settings"]>;
  };
  dialog: {
    selectFiles(): Promise<IpcSuccessValue<typeof ipcChannels.dialogSelectFiles>["paths"]>;
  };
}

export class OnePixApiError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "OnePixApiError";
  }
}

const m1FailureMessages = new Map<string, string>([
  ["M1_IPC_INVALID_COMMAND", "Request failed"],
  ["M1_IPC_INVALID_REQUEST", "Invalid request"],
  ["M1_IPC_INVALID_RESPONSE", "Request failed"],
  ["M1_IPC_INTERNAL", "Request failed"],
  ["M1_IPC_UNAVAILABLE", "Service unavailable"],
  ["M1_IPC_UNTRUSTED_SENDER", "Request failed"],
  ["M1_UTILITY_NOT_READY", "Service unavailable"],
]);

function invalidRequest(): OnePixApiError {
  return new OnePixApiError("M1_PRELOAD_INVALID_REQUEST", "Invalid request");
}

function invalidResponse(): OnePixApiError {
  return new OnePixApiError("M1_PRELOAD_INVALID_RESPONSE", "Request failed");
}

function unavailable(): OnePixApiError {
  return new OnePixApiError("M1_PRELOAD_UNAVAILABLE", "Service unavailable");
}

function m1Failure(code: string): OnePixApiError {
  const message = m1FailureMessages.get(code);
  return message === undefined
    ? new OnePixApiError("M1_PRELOAD_FAILURE", "Request failed")
    : new OnePixApiError(code, message);
}

function validateRequest<Channel extends IpcChannel>(
  channel: Channel,
  request: unknown,
): IpcRequest<Channel> {
  try {
    const parsed = ipcContract[channel].request.safeParse(request);
    if (parsed.success) {
      return parsed.data as IpcRequest<Channel>;
    }
  } catch {
    // Contract failures never surface candidate values or parser diagnostics.
  }
  throw invalidRequest();
}

function validateResponse<Channel extends IpcChannel>(
  channel: Channel,
  response: unknown,
): IpcResponse<Channel> {
  try {
    const parsed = ipcContract[channel].response.safeParse(response);
    if (parsed.success) {
      return parsed.data as IpcResponse<Channel>;
    }
  } catch {
    // Contract failures never surface candidate values or parser diagnostics.
  }
  throw invalidResponse();
}

function parseTaskEvent(value: unknown): TaskEventEnvelope | undefined {
  const eventSchema = ipcContract[ipcChannels.taskSubscribe].event;
  if (eventSchema === undefined) {
    return undefined;
  }
  try {
    const parsed = eventSchema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function createOnePixApi(port: IpcRendererPort): OnePixApi {
  const invoke = async <Channel extends IpcChannel>(
    channel: Channel,
    request: unknown,
  ): Promise<IpcSuccessValue<Channel>> => {
    const parsedRequest = validateRequest(channel, request);
    return invokeValidated(channel, parsedRequest);
  };

  const invokeValidated = async <Channel extends IpcChannel>(
    channel: Channel,
    request: IpcRequest<Channel>,
  ): Promise<IpcSuccessValue<Channel>> => {
    let response: unknown;
    try {
      response = await port.invoke(channel, request);
    } catch {
      throw unavailable();
    }

    const parsedResponse = validateResponse(channel, response);
    if (!parsedResponse.ok) {
      throw m1Failure(parsedResponse.error.code);
    }
    return parsedResponse.value as IpcSuccessValue<Channel>;
  };

  const subscribe = async (
    taskId: IpcRequest<typeof ipcChannels.taskSubscribe>["task_id"],
    listener: (event: TaskEvent) => void,
  ): Promise<() => void> => {
    const request = validateRequest(ipcChannels.taskSubscribe, { task_id: taskId });
    if (typeof listener !== "function") {
      throw invalidRequest();
    }

    let active = true;
    let ready = false;
    let disposePortListener: (() => void) | undefined;
    const pendingEvents: TaskEvent[] = [];
    const notify = (event: TaskEvent): void => {
      try {
        listener(event);
      } catch {
        // Renderer callbacks are isolated from the Electron event bridge.
      }
    };
    const dispose = (): void => {
      if (!active) {
        return;
      }
      active = false;
      pendingEvents.length = 0;
      const ownedDisposer = disposePortListener;
      disposePortListener = undefined;
      if (ownedDisposer !== undefined) {
        try {
          ownedDisposer();
        } catch {
          // Cleanup is terminal and idempotent even when Electron disposal fails.
        }
      }
    };
    const receive = (value: unknown): void => {
      if (!active) {
        return;
      }
      const event = parseTaskEvent(value);
      if (event === undefined || event.task_id !== request.task_id) {
        return;
      }
      if (!ready) {
        pendingEvents.push(event.event);
        return;
      }
      notify(event.event);
    };

    try {
      const disposer = port.subscribe(ipcChannels.taskSubscribe, receive);
      if (typeof disposer !== "function") {
        active = false;
        throw unavailable();
      }
      disposePortListener = disposer;
    } catch {
      active = false;
      throw unavailable();
    }

    try {
      await invokeValidated(ipcChannels.taskSubscribe, request);
    } catch (error) {
      dispose();
      throw error;
    }

    ready = true;
    for (const event of pendingEvents.splice(0)) {
      if (!active) {
        break;
      }
      notify(event);
    }
    return dispose;
  };

  return {
    health: {
      get: () => invoke(ipcChannels.healthGet, {}),
    },
    task: {
      start: (input) => invoke(ipcChannels.taskStart, { input, schema_version: 1 }),
      cancel: (taskId) => invoke(ipcChannels.taskCancel, { task_id: taskId }),
      resume: (taskId) => invoke(ipcChannels.taskResume, { task_id: taskId }),
      subscribe,
    },
    settings: {
      get: async () => (await invoke(ipcChannels.settingsGet, {})).settings,
      update: async (settings) =>
        (await invoke(ipcChannels.settingsUpdate, { settings })).settings,
    },
    dialog: {
      selectFiles: async () => (await invoke(ipcChannels.dialogSelectFiles, {})).paths,
    },
  };
}

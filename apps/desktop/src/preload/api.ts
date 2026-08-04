import {
  ipcChannels,
  ipcContract,
  type IpcChannel,
  type IpcRequest,
  type IpcResponse,
  type TaskActivity,
} from "@onepix/contracts";
import type { WorkflowCatalogEntry } from "@onepix/model-ports";

import { sanitizeSettingsForRenderer } from "../shared/settings-sanitizer.js";

type IpcSuccessValue<Channel extends IpcChannel> = Extract<
  IpcResponse<Channel>,
  { ok: true }
>["value"];

type TaskEventEnvelope = ReturnType<
  NonNullable<(typeof ipcContract)[typeof ipcChannels.taskSubscribe]["event"]>["parse"]
>;

export type { TaskActivity } from "@onepix/contracts";
export type TaskEvent = TaskActivity;

type TaskListener = (event: TaskEvent) => void;

interface TaskSubscription {
  active: boolean;
  disposePortListener: (() => void) | undefined;
  flushing: boolean;
  readonly listener: TaskListener;
  owners: number;
  readonly queue: TaskEvent[];
  ready: boolean;
  readonly taskId: string;
}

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
  history: {
    deleteTask(
      taskId: IpcRequest<typeof ipcChannels.historyDeleteTask>["task_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.historyDeleteTask>>;
    exportTask(
      taskId: IpcRequest<typeof ipcChannels.historyExportTask>["task_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.historyExportTask>>;
    get(
      taskId: IpcRequest<typeof ipcChannels.historyGet>["task_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.historyGet>>;
    list(
      query: IpcRequest<typeof ipcChannels.historyList>["query"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.historyList>>;
    importLegacy(): Promise<
      IpcSuccessValue<typeof ipcChannels.historyImportLegacy>
    >;
    saveVideo(
      taskId: IpcRequest<typeof ipcChannels.historySaveVideo>["task_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.historySaveVideo>>;
  };
  providers: {
    actionTransferCatalog(): Promise<
      IpcSuccessValue<
        typeof ipcChannels.providerActionTransferCatalog
      >["capabilities"]
    >;
    catalog(): Promise<
      IpcSuccessValue<typeof ipcChannels.providerCatalog>["providers"]
    >;
    i2vCatalog(): Promise<
      IpcSuccessValue<typeof ipcChannels.providerI2vCatalog>["capabilities"]
    >;
    list(): Promise<
      IpcSuccessValue<typeof ipcChannels.providerList>["profiles"]
    >;
    setCredential(
      profileId: IpcRequest<
        typeof ipcChannels.providerCredentialSet
      >["profile_id"],
      credential: IpcRequest<
        typeof ipcChannels.providerCredentialSet
      >["credential"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.providerCredentialSet>>;
    test(
      profileId: IpcRequest<typeof ipcChannels.providerTest>["profile_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.providerTest>>;
    upsert(
      profile: IpcRequest<typeof ipcChannels.providerUpsert>["profile"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.providerUpsert>["profile"]>;
    workflowCatalog(): Promise<readonly WorkflowCatalogEntry[]>;
    refreshWorkflows(
      profileId: IpcRequest<
        typeof ipcChannels.providerWorkflowRefresh
      >["profile_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.providerWorkflowRefresh>>;
  };
  task: {
    prepare(): Promise<IpcSuccessValue<typeof ipcChannels.taskPrepare>>;
    start(
      taskId: IpcRequest<typeof ipcChannels.taskStart>["task_id"],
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
    ): () => void;
  };
  resource: {
    select(
      taskId: IpcRequest<typeof ipcChannels.resourceSelect>["task_id"],
      kind: IpcRequest<typeof ipcChannels.resourceSelect>["kind"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.resourceSelect>>;
    selectAssets(
      taskId: IpcRequest<typeof ipcChannels.resourceSelectAssets>["task_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.resourceSelectAssets>>;
    selectImages(
      taskId: IpcRequest<typeof ipcChannels.resourceSelectImages>["task_id"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.resourceSelectImages>>;
  };
  settings: {
    get(): Promise<IpcSuccessValue<typeof ipcChannels.settingsGet>["settings"]>;
    update(
      settings: IpcRequest<typeof ipcChannels.settingsUpdate>["settings"],
    ): Promise<IpcSuccessValue<typeof ipcChannels.settingsUpdate>["settings"]>;
  };
  templates: {
    list(): Promise<
      IpcSuccessValue<typeof ipcChannels.templateList>["templates"]
    >;
    preview(
      request: IpcRequest<typeof ipcChannels.templatePreview>,
    ): Promise<
      IpcSuccessValue<typeof ipcChannels.templatePreview>["preview"]
    >;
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
  ["CONFIG_MISSING", "History task is unavailable"],
  ["INPUT_INVALID", "Invalid request"],
  ["M1_IPC_INVALID_COMMAND", "Request failed"],
  ["M1_IPC_INVALID_REQUEST", "Invalid request"],
  ["M1_IPC_INVALID_RESPONSE", "Request failed"],
  ["M1_IPC_INTERNAL", "Request failed"],
  ["M1_IPC_UNAVAILABLE", "Service unavailable"],
  ["M1_IPC_UNTRUSTED_SENDER", "Request failed"],
  ["M1_UTILITY_NOT_READY", "Service unavailable"],
  ["M3_PREVIEW_CANCELLED", "Preview cancelled"],
  ["M3_PREVIEW_FAILED", "Template preview failed"],
  ["M3_PREVIEW_IN_PROGRESS", "Preview already requested"],
  ["M3_PREVIEW_UNAVAILABLE", "Preview unavailable"],
  ["STORAGE_FAILED", "History task data is unavailable"],
  ["TASK_CANCELLED", "History request cancelled"],
  ["TASK_INTERRUPTED", "History service unavailable"],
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
  if (typeof then !== "function") {
    return undefined;
  }
  try {
    return Reflect.apply(then, value, [ignoreThenSettlement, ignoreThenSettlement]);
  } catch {
    return undefined;
  }
}

function notifyTaskListener(listener: TaskListener, event: TaskEvent): void {
  let result: unknown;
  try {
    result = (listener as (event: TaskEvent) => unknown)(event);
  } catch {
    return;
  }
  const directThenReturn = observeThenableOnce(result);
  observeThenableOnce(directThenReturn);
}

export function createOnePixApi(port: IpcRendererPort): OnePixApi {
  const taskSubscriptions = new Map<string, Map<TaskListener, TaskSubscription>>();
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

  const forgetSubscription = (subscription: TaskSubscription): void => {
    const listeners = taskSubscriptions.get(subscription.taskId);
    if (listeners?.get(subscription.listener) !== subscription) {
      return;
    }
    listeners.delete(subscription.listener);
    if (listeners.size === 0) {
      taskSubscriptions.delete(subscription.taskId);
    }
  };

  const deactivateSubscription = (subscription: TaskSubscription): void => {
    if (!subscription.active) {
      return;
    }
    subscription.active = false;
    subscription.ready = false;
    subscription.owners = 0;
    subscription.queue.length = 0;
    forgetSubscription(subscription);
    const disposePortListener = subscription.disposePortListener;
    subscription.disposePortListener = undefined;
    if (disposePortListener !== undefined) {
      try {
        disposePortListener();
      } catch {
        // The receiver is already inactive, so cleanup remains idempotent.
      }
    }
  };

  const flushSubscription = (subscription: TaskSubscription): void => {
    if (
      !subscription.active ||
      !subscription.ready ||
      subscription.flushing
    ) {
      return;
    }
    subscription.flushing = true;
    try {
      while (subscription.active && subscription.queue.length > 0) {
        const event = subscription.queue.shift();
        if (event !== undefined) {
          notifyTaskListener(subscription.listener, event);
        }
      }
    } finally {
      subscription.flushing = false;
    }
  };

  const createOwnerDisposer = (subscription: TaskSubscription): (() => void) => {
    let owned = true;
    return () => {
      if (!owned) {
        return;
      }
      owned = false;
      if (!subscription.active) {
        return;
      }
      subscription.owners -= 1;
      if (subscription.owners === 0) {
        deactivateSubscription(subscription);
      }
    };
  };

  const subscribe = (
    taskId: IpcRequest<typeof ipcChannels.taskSubscribe>["task_id"],
    listener: TaskListener,
  ): (() => void) => {
    const request = validateRequest(ipcChannels.taskSubscribe, { task_id: taskId });
    if (typeof listener !== "function") {
      throw invalidRequest();
    }

    const existing = taskSubscriptions.get(request.task_id)?.get(listener);
    if (existing !== undefined && existing.active) {
      existing.owners += 1;
      return createOwnerDisposer(existing);
    }

    const subscription: TaskSubscription = {
      active: true,
      disposePortListener: undefined,
      flushing: false,
      listener,
      owners: 1,
      queue: [],
      ready: false,
      taskId: request.task_id,
    };
    const receive = (value: unknown): void => {
      if (!subscription.active) {
        return;
      }
      const event = parseTaskEvent(value);
      if (event === undefined || event.task_id !== request.task_id) {
        return;
      }
      subscription.queue.push(event.event);
      flushSubscription(subscription);
    };

    try {
      const disposer = port.subscribe(ipcChannels.taskSubscribe, receive);
      if (typeof disposer !== "function") {
        deactivateSubscription(subscription);
        throw unavailable();
      }
      subscription.disposePortListener = disposer;
    } catch {
      deactivateSubscription(subscription);
      throw unavailable();
    }

    const listeners = taskSubscriptions.get(request.task_id) ?? new Map();
    listeners.set(listener, subscription);
    taskSubscriptions.set(request.task_id, listeners);

    void invokeValidated(ipcChannels.taskSubscribe, request).then(
      () => {
        if (!subscription.active) {
          return;
        }
        subscription.ready = true;
        flushSubscription(subscription);
      },
      () => {
        deactivateSubscription(subscription);
      },
    );
    return createOwnerDisposer(subscription);
  };

  return Object.freeze({
    health: Object.freeze({
      get: () => invoke(ipcChannels.healthGet, {}),
    }),
    history: Object.freeze({
      deleteTask: (
        taskId: IpcRequest<typeof ipcChannels.historyDeleteTask>["task_id"],
      ) => invoke(ipcChannels.historyDeleteTask, { task_id: taskId }),
      exportTask: (
        taskId: IpcRequest<typeof ipcChannels.historyExportTask>["task_id"],
      ) => invoke(ipcChannels.historyExportTask, { task_id: taskId }),
      get: (
        taskId: IpcRequest<typeof ipcChannels.historyGet>["task_id"],
      ) => invoke(ipcChannels.historyGet, { task_id: taskId }),
      list: (
        query: IpcRequest<typeof ipcChannels.historyList>["query"],
      ) => invoke(ipcChannels.historyList, { query }),
      importLegacy: () => invoke(ipcChannels.historyImportLegacy, {}),
      saveVideo: (
        taskId: IpcRequest<typeof ipcChannels.historySaveVideo>["task_id"],
      ) => invoke(ipcChannels.historySaveVideo, { task_id: taskId }),
    }),
    providers: Object.freeze({
      actionTransferCatalog: async () =>
        (await invoke(
          ipcChannels.providerActionTransferCatalog,
          {},
        )).capabilities,
      catalog: async () =>
        (await invoke(ipcChannels.providerCatalog, {})).providers,
      i2vCatalog: async () =>
        (await invoke(ipcChannels.providerI2vCatalog, {})).capabilities,
      list: async () => (await invoke(ipcChannels.providerList, {})).profiles,
      setCredential: (
        profileId: IpcRequest<
          typeof ipcChannels.providerCredentialSet
        >["profile_id"],
        credential: IpcRequest<
          typeof ipcChannels.providerCredentialSet
        >["credential"],
      ) => invoke(ipcChannels.providerCredentialSet, {
        credential,
        profile_id: profileId,
      }),
      test: (
        profileId: IpcRequest<typeof ipcChannels.providerTest>["profile_id"],
      ) => invoke(ipcChannels.providerTest, { profile_id: profileId }),
      upsert: async (
        profile: IpcRequest<typeof ipcChannels.providerUpsert>["profile"],
      ) => (await invoke(ipcChannels.providerUpsert, { profile })).profile,
      workflowCatalog: async () =>
        (await invoke(ipcChannels.providerWorkflowCatalog, {})).workflows,
      refreshWorkflows: (
        profileId: IpcRequest<
          typeof ipcChannels.providerWorkflowRefresh
        >["profile_id"],
      ) => invoke(ipcChannels.providerWorkflowRefresh, {
        profile_id: profileId,
      }),
    }),
    task: Object.freeze({
      prepare: () => invoke(ipcChannels.taskPrepare, {}),
      start: (
        taskId: IpcRequest<typeof ipcChannels.taskStart>["task_id"],
        input: IpcRequest<typeof ipcChannels.taskStart>["input"],
      ) => invoke(ipcChannels.taskStart, { input, task_id: taskId }),
      cancel: (
        taskId: IpcRequest<typeof ipcChannels.taskCancel>["task_id"],
      ) => invoke(ipcChannels.taskCancel, { task_id: taskId }),
      resume: (
        taskId: IpcRequest<typeof ipcChannels.taskResume>["task_id"],
      ) => invoke(ipcChannels.taskResume, { task_id: taskId }),
      subscribe,
    }),
    resource: Object.freeze({
      select: (
        taskId: IpcRequest<typeof ipcChannels.resourceSelect>["task_id"],
        kind: IpcRequest<typeof ipcChannels.resourceSelect>["kind"],
      ) => invoke(ipcChannels.resourceSelect, { kind, task_id: taskId }),
      selectAssets: (
        taskId: IpcRequest<typeof ipcChannels.resourceSelectAssets>["task_id"],
      ) => invoke(ipcChannels.resourceSelectAssets, { task_id: taskId }),
      selectImages: (
        taskId: IpcRequest<typeof ipcChannels.resourceSelectImages>["task_id"],
      ) => invoke(ipcChannels.resourceSelectImages, { task_id: taskId }),
    }),
    settings: Object.freeze({
      get: async () =>
        sanitizeSettingsForRenderer(
          (await invoke(ipcChannels.settingsGet, {})).settings,
        ) as IpcSuccessValue<typeof ipcChannels.settingsGet>["settings"],
      update: async (
        settings: IpcRequest<typeof ipcChannels.settingsUpdate>["settings"],
      ) =>
        sanitizeSettingsForRenderer(
          (await invoke(ipcChannels.settingsUpdate, { settings })).settings,
        ) as IpcSuccessValue<typeof ipcChannels.settingsUpdate>["settings"],
    }),
    templates: Object.freeze({
      list: async () => (await invoke(ipcChannels.templateList, {})).templates,
      preview: async (
        request: IpcRequest<typeof ipcChannels.templatePreview>,
      ) =>
        (await invoke(ipcChannels.templatePreview, request)).preview,
    }),
  });
}

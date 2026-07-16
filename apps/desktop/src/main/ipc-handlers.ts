import {
  ipcChannels,
  ipcContract,
  utilityCommandSchema,
  utilityEventSchema,
  type IpcChannel,
  type UtilityCommand,
} from "@onepix/contracts";
import {
  pipelineStages,
  type PipelineRequestV1,
  type ProgressEvent,
  type TaskEventRecordV1,
} from "@onepix/domain";

import {
  resolveTrustedSender,
  type CurrentFrameResolver,
  type TrustedSenderSnapshot,
} from "./sender-policy.js";
import { sanitizeSettingsForRenderer } from "../shared/settings-sanitizer.js";

type Dispose = () => void;

export interface IpcSender {
  send(channel: string, value: unknown): void;
}

export interface IpcInvokeEvent {
  readonly sender?: IpcSender;
  readonly senderFrame?: unknown;
}

export type IpcHandler = (event: IpcInvokeEvent, request: unknown) => Promise<unknown>;

export interface IpcMainAdapter {
  /**
   * Atomically exchanges one logical route. Production implements this over one stable
   * ipcMain router and an adapter-owned logical-handler map. A true result is the exact
   * expected-to-replacement swap; false or throw guarantees no logical route mutation.
   */
  exchangeHandler(
    channel: string,
    expected: IpcHandler | undefined,
    replacement: IpcHandler | undefined,
  ): boolean;
}

export interface SenderLifecycleAdapter {
  isDestroyed(sender: IpcSender): boolean;
  onDestroyed(sender: IpcSender, listener: () => void): Dispose;
  onNavigated(sender: IpcSender, listener: () => void): Dispose;
}

export interface IpcHandlerDependencies {
  appOrigin: string;
  clock: { now(): Date };
  dialogService: { selectFiles(): Promise<string[]> };
  frameResolver: CurrentFrameResolver;
  ipcMain: IpcMainAdapter;
  nextRequestId(): string;
  nextTaskId(): string;
  senderLifecycle: SenderLifecycleAdapter;
  settingsService: {
    get(): Promise<unknown>;
    update(settings: unknown): Promise<unknown>;
  };
  utility: {
    request(command: UtilityCommand): void;
    subscribe(listener: (event: unknown) => void): Dispose;
  };
  utilityHealth: { isReady(): boolean };
}

interface Registration {
  readonly routes: ReadonlyMap<IpcChannel, IpcHandler>;
  debugSnapshot(): {
    activeSenders: number;
    activeTaskSubscriptions: number;
  };
  dispose(): void;
  retireAfterReplacement(): void;
}

interface SenderEntry {
  active: boolean;
  readonly frame: TrustedSenderSnapshot;
  readonly pendingTaskEvents: Map<string, unknown[]>;
  readonly readyTasks: Set<string>;
  readonly send: (channel: string, value: unknown) => void;
  readonly sender: IpcSender;
  readonly tasks: Set<string>;
  disposers: Dispose[];
}

class IpcFailure extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const registrations = new WeakMap<IpcMainAdapter, HandlerRegistration>();
const pendingCleanup = new WeakMap<IpcMainAdapter, Set<Dispose>>();
const channels = Object.keys(ipcContract) as IpcChannel[];
const MAX_PENDING_TASK_EVENTS = 64;

function retainCleanup(ipcMain: IpcMainAdapter, action: Dispose): void {
  const actions = pendingCleanup.get(ipcMain) ?? new Set<Dispose>();
  actions.add(action);
  pendingCleanup.set(ipcMain, actions);
}

function retryPendingCleanup(ipcMain: IpcMainAdapter): void {
  const actions = pendingCleanup.get(ipcMain);
  if (actions === undefined) {
    return;
  }
  for (const action of [...actions]) {
    try {
      action();
      actions.delete(action);
    } catch {
      // Ownership remains in the adapter barrier for the next registration attempt.
    }
  }
  if (actions.size === 0) {
    pendingCleanup.delete(ipcMain);
    return;
  }
  throw new Error("IPC cleanup pending");
}

function failure(channel: IpcChannel, code: string, message: string): unknown {
  return ipcContract[channel].response.parse({ error: { code, message }, ok: false });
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

function successResponse(channel: IpcChannel, value: unknown): unknown {
  try {
    const parsed = ipcContract[channel].response.safeParse({ ok: true, value });
    return parsed.success
      ? parsed.data
      : failure(channel, "M1_IPC_INVALID_RESPONSE", "Request failed");
  } catch {
    return failure(channel, "M1_IPC_INVALID_RESPONSE", "Request failed");
  }
}

function parseCommand(value: unknown): UtilityCommand {
  try {
    const parsed = utilityCommandSchema.safeParse(value);
    if (parsed.success) {
      return parsed.data;
    }
  } catch {
    // The fixed failure below contains no candidate data or parser diagnostics.
  }
  throw new IpcFailure("M1_IPC_INVALID_COMMAND", "Request failed");
}

class HandlerRegistration implements Registration {
  readonly #deferredCleanup = new Set<Dispose>();
  readonly #dependencies: IpcHandlerDependencies;
  readonly #entries = new Map<IpcSender, SenderEntry>();
  readonly #routes = new Map<IpcChannel, IpcHandler>();
  #active = false;
  readonly #ownedRoutes = new Set<IpcChannel>();
  readonly #pendingCleanup = () => {
    this.#releaseOwnedRoutes();
    this.#retryDeferredCleanup();
    if (this.#ownedRoutes.size > 0 || this.#deferredCleanup.size > 0) {
      throw new Error("IPC cleanup pending");
    }
  };
  #utilityUnsubscribe: Dispose | undefined;

  constructor(dependencies: IpcHandlerDependencies) {
    this.#dependencies = dependencies;
    for (const channel of channels) {
      this.#routes.set(channel, (event, request) => this.#handle(channel, event, request));
    }
  }

  get routes(): ReadonlyMap<IpcChannel, IpcHandler> {
    return this.#routes;
  }

  debugSnapshot(): { activeSenders: number; activeTaskSubscriptions: number } {
    let activeTaskSubscriptions = 0;
    for (const entry of this.#entries.values()) {
      if (entry.active) {
        activeTaskSubscriptions += entry.tasks.size;
      }
    }
    return {
      activeSenders: [...this.#entries.values()].filter((entry) => entry.active).length,
      activeTaskSubscriptions,
    };
  }

  activate(): void {
    this.#active = true;
    for (const channel of channels) {
      this.#ownedRoutes.add(channel);
    }
  }

  attachUtilityIngress(): void {
    this.#utilityUnsubscribe = this.#dependencies.utility.subscribe((value) => {
      this.#onUtilityEvent(value);
    });
  }

  dispose(): void {
    this.#deactivate();
    this.#releaseOwnedRoutes();
    if (registrations.get(this.#dependencies.ipcMain) === this) {
      registrations.delete(this.#dependencies.ipcMain);
    }
    this.#retryDeferredCleanup();
    this.#retainPendingCleanup();
  }

  retireAfterReplacement(): void {
    this.#ownedRoutes.clear();
    this.#deactivate();
    this.#retryDeferredCleanup();
    this.#retainPendingCleanup();
  }

  #addSubscription(
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
    taskId: string,
    ready = true,
  ): void {
    if (!this.#active || this.#isSenderDestroyed(sender)) {
      throw new IpcFailure("M1_IPC_UNAVAILABLE", "Service unavailable");
    }

    const current = this.#entries.get(sender);
    if (
      current !== undefined &&
      current.active &&
      current.frame.frameToken === frame.frameToken &&
      current.frame.processId === frame.processId &&
      current.frame.routingId === frame.routingId
    ) {
      current.tasks.add(taskId);
      if (ready) {
        this.#activateTaskSubscription(current, taskId);
      }
      return;
    }
    if (current !== undefined) {
      this.#invalidateEntry(current);
    }

    const entry: SenderEntry = {
      active: true,
      disposers: [],
      frame,
      pendingTaskEvents: new Map(),
      readyTasks: new Set(),
      send,
      sender,
      tasks: new Set([taskId]),
    };
    const invalidate = () => this.#invalidateEntry(entry);
    try {
      const disposeDestroyed = this.#dependencies.senderLifecycle.onDestroyed(sender, invalidate);
      if (!entry.active) {
        this.#runOrDefer(disposeDestroyed);
        throw new IpcFailure("M1_IPC_UNAVAILABLE", "Service unavailable");
      }
      entry.disposers.push(disposeDestroyed);
      const disposeNavigated = this.#dependencies.senderLifecycle.onNavigated(sender, invalidate);
      if (!entry.active) {
        this.#runOrDefer(disposeNavigated);
        throw new IpcFailure("M1_IPC_UNAVAILABLE", "Service unavailable");
      }
      entry.disposers.push(disposeNavigated);
    } catch (error) {
      const failure =
        error instanceof IpcFailure
          ? error
          : new IpcFailure("M1_IPC_INTERNAL", "Request failed");
      this.#invalidateEntry(entry);
      throw failure;
    }
    if (!entry.active || !this.#active || this.#isSenderDestroyed(sender)) {
      this.#invalidateEntry(entry);
      throw new IpcFailure("M1_IPC_UNAVAILABLE", "Service unavailable");
    }
    this.#entries.set(sender, entry);
    if (ready) {
      this.#activateTaskSubscription(entry, taskId);
    }
  }

  #activateTaskSubscription(entry: SenderEntry, taskId: string): void {
    entry.readyTasks.add(taskId);
    const pending = entry.pendingTaskEvents.get(taskId) ?? [];
    entry.pendingTaskEvents.delete(taskId);
    for (const eventValue of pending) {
      try {
        entry.send(ipcChannels.taskSubscribe, eventValue);
      } catch {
        this.#invalidateEntry(entry);
        throw new IpcFailure("M1_IPC_UNAVAILABLE", "Service unavailable");
      }
    }
  }

  #commandMetadata() {
    return {
      request_id: this.#dependencies.nextRequestId(),
      schema_version: 1 as const,
      timestamp: this.#dependencies.clock.now().toISOString(),
    };
  }

  #deactivate(): void {
    if (this.#active) {
      this.#active = false;
    }
    for (const entry of [...this.#entries.values()]) {
      this.#invalidateEntry(entry);
    }
    const unsubscribe = this.#utilityUnsubscribe;
    this.#utilityUnsubscribe = undefined;
    if (unsubscribe !== undefined) {
      this.#runOrDefer(unsubscribe);
    }
  }

  async #dispatch(
    channel: IpcChannel,
    request: unknown,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    send: (channel: string, value: unknown) => void,
  ): Promise<unknown> {
    switch (channel) {
      case ipcChannels.dialogSelectFiles:
        this.#requireActive();
        return { paths: await this.#dependencies.dialogService.selectFiles() };
      case ipcChannels.healthGet:
        this.#requireUtilityReady();
        return {};
      case ipcChannels.settingsGet:
        this.#requireActive();
        return {
          settings: sanitizeSettingsForRenderer(
            await this.#dependencies.settingsService.get(),
          ),
        };
      case ipcChannels.settingsUpdate:
        this.#requireActive();
        return {
          settings: sanitizeSettingsForRenderer(
            await this.#dependencies.settingsService.update(
              (request as { settings: unknown }).settings,
            ),
          ),
        };
      case ipcChannels.taskStart: {
        this.#requireUtilityReady();
        const taskId = this.#dependencies.nextTaskId();
        const command = parseCommand({
          ...this.#commandMetadata(),
          input: (request as { input: PipelineRequestV1 }).input,
          task_id: taskId,
          type: "task.start",
        });
        this.#requireActive();
        this.#addSubscription(sender, frame, send, taskId, false);
        try {
          this.#dependencies.utility.request(command);
        } catch (error) {
          this.#removeTaskCapture(sender, taskId);
          throw error;
        }
        return { task_id: taskId };
      }
      case ipcChannels.taskCancel:
      case ipcChannels.taskResume: {
        this.#requireUtilityReady();
        const taskId = (request as { task_id: string }).task_id;
        const command = parseCommand({
          ...this.#commandMetadata(),
          task_id: taskId,
          type: channel === ipcChannels.taskCancel ? "task.cancel" : "task.resume",
        });
        this.#requireActive();
        this.#dependencies.utility.request(command);
        return { task_id: taskId };
      }
      case ipcChannels.taskSubscribe: {
        this.#requireUtilityReady();
        this.#requireActive();
        const taskId = (request as { task_id: string }).task_id;
        this.#addSubscription(sender, frame, send, taskId);
        return { task_id: taskId };
      }
    }
  }

  async #handle(channel: IpcChannel, event: IpcInvokeEvent, request: unknown): Promise<unknown> {
    if (!this.#active) {
      return failure(channel, "M1_IPC_UNAVAILABLE", "Service unavailable");
    }

    let sender: IpcSender | undefined;
    let senderFrame: unknown;
    let send: ((channel: string, value: unknown) => void) | undefined;
    try {
      sender = event.sender;
      senderFrame = event.senderFrame;
      const senderSend = sender?.send;
      if (typeof senderSend === "function" && sender !== undefined) {
        send = (channel, value) => senderSend.call(sender, channel, value);
      }
    } catch {
      sender = undefined;
      senderFrame = undefined;
      send = undefined;
    }
    const frame = resolveTrustedSender(
      senderFrame,
      this.#dependencies.appOrigin,
      this.#dependencies.frameResolver,
    );
    if (sender === undefined || send === undefined || frame === undefined) {
      return failure(channel, "M1_IPC_UNTRUSTED_SENDER", "Untrusted sender");
    }

    const parsedRequest = parseRequest(channel, request);
    if (!parsedRequest.success) {
      return failure(channel, "M1_IPC_INVALID_REQUEST", "Invalid request");
    }

    try {
      const value = await this.#dispatch(channel, parsedRequest.value, sender, frame, send);
      if (!this.#active) {
        return failure(channel, "M1_IPC_UNAVAILABLE", "Service unavailable");
      }
      return successResponse(channel, value);
    } catch (error) {
      if (!this.#active) {
        return failure(channel, "M1_IPC_UNAVAILABLE", "Service unavailable");
      }
      if (error instanceof IpcFailure) {
        return failure(channel, error.code, error.message);
      }
      return failure(channel, "M1_IPC_INTERNAL", "Request failed");
    }
  }

  #invalidateEntry(entry: SenderEntry): void {
    if (!entry.active) {
      return;
    }
    entry.active = false;
    if (this.#entries.get(entry.sender) === entry) {
      this.#entries.delete(entry.sender);
    }
    entry.tasks.clear();
    entry.readyTasks.clear();
    entry.pendingTaskEvents.clear();
    const disposers = entry.disposers;
    entry.disposers = [];
    for (const disposer of disposers.reverse()) {
      this.#runOrDefer(disposer);
    }
  }

  #removeTaskCapture(sender: IpcSender, taskId: string): void {
    const entry = this.#entries.get(sender);
    if (entry === undefined) {
      return;
    }
    entry.tasks.delete(taskId);
    entry.readyTasks.delete(taskId);
    entry.pendingTaskEvents.delete(taskId);
    if (entry.tasks.size === 0) {
      this.#invalidateEntry(entry);
    }
  }

  #onUtilityEvent(value: unknown): void {
    if (!this.#active) {
      return;
    }
    let parsed: ReturnType<typeof utilityEventSchema.safeParse>;
    try {
      parsed = utilityEventSchema.safeParse(value);
    } catch {
      return;
    }
    if (
      !parsed.success ||
      (
        parsed.data.type !== "task.event" &&
        parsed.data.type !== "task.failed" &&
        parsed.data.type !== "task.interrupted"
      )
    ) {
      return;
    }
    const projected = parsed.data.type === "task.event"
      ? projectTaskEvent(parsed.data.event)
      : parsed.data.type === "task.failed"
        ? { action: "Task failed", event_type: "failed", progress: 0 }
        : {
          action: "Utility restarting",
          event_type: "interrupted",
          progress: 0,
        };
    if (projected === undefined) {
      return;
    }
    const eventValue = {
      event: projected,
      task_id: parsed.data.task_id,
    };
    const eventSchema = ipcContract[ipcChannels.taskSubscribe].event;
    if (eventSchema === undefined || !eventSchema.safeParse(eventValue).success) {
      return;
    }

    for (const entry of [...this.#entries.values()]) {
      if (!this.#active || !entry.active || !entry.tasks.has(parsed.data.task_id)) {
        continue;
      }
      let destroyed = true;
      try {
        destroyed = this.#dependencies.senderLifecycle.isDestroyed(entry.sender);
      } catch {
        // A lifecycle adapter failure invalidates the sender entry.
      }
      const current = destroyed
        ? undefined
        : resolveTrustedSender(
            entry.frame.frame,
            this.#dependencies.appOrigin,
            this.#dependencies.frameResolver,
          );
      if (
        current === undefined ||
        current.frameToken !== entry.frame.frameToken ||
        current.processId !== entry.frame.processId ||
        current.routingId !== entry.frame.routingId
      ) {
        this.#invalidateEntry(entry);
        continue;
      }
      if (!entry.readyTasks.has(parsed.data.task_id)) {
        const pending = entry.pendingTaskEvents.get(parsed.data.task_id) ?? [];
        pending.push(eventValue);
        if (pending.length > MAX_PENDING_TASK_EVENTS) {
          pending.shift();
        }
        entry.pendingTaskEvents.set(parsed.data.task_id, pending);
        continue;
      }
      try {
        entry.send(ipcChannels.taskSubscribe, eventValue);
      } catch {
        this.#invalidateEntry(entry);
      }
    }
  }

  #isSenderDestroyed(sender: IpcSender): boolean {
    try {
      return this.#dependencies.senderLifecycle.isDestroyed(sender);
    } catch {
      return true;
    }
  }

  #requireActive(): void {
    if (!this.#active) {
      throw new IpcFailure("M1_IPC_UNAVAILABLE", "Service unavailable");
    }
  }

  #requireUtilityReady(): void {
    this.#requireActive();
    if (!this.#dependencies.utilityHealth.isReady()) {
      throw new IpcFailure("M1_UTILITY_NOT_READY", "Service unavailable");
    }
    this.#requireActive();
  }

  #releaseOwnedRoutes(): void {
    for (const channel of [...this.#ownedRoutes]) {
      const handler = this.#routes.get(channel);
      if (handler === undefined) {
        this.#ownedRoutes.delete(channel);
        continue;
      }
      try {
        this.#dependencies.ipcMain.exchangeHandler(channel, handler, undefined);
        this.#ownedRoutes.delete(channel);
      } catch {
        // The strong adapter CAS contract keeps the route unchanged and retryable.
      }
    }
  }

  #retainPendingCleanup(): void {
    if (this.#ownedRoutes.size > 0 || this.#deferredCleanup.size > 0) {
      retainCleanup(this.#dependencies.ipcMain, this.#pendingCleanup);
    }
  }

  #retryDeferredCleanup(): void {
    for (const disposer of [...this.#deferredCleanup]) {
      try {
        disposer();
        this.#deferredCleanup.delete(disposer);
      } catch {
        // A later idempotent dispose retries retained cleanup ownership.
      }
    }
  }

  #runOrDefer(disposer: Dispose): void {
    try {
      disposer();
    } catch {
      this.#deferredCleanup.add(disposer);
    }
  }
}

function projectTaskEvent(record: TaskEventRecordV1): ProgressEvent | undefined {
  if (record.kind !== "pipeline") {
    return undefined;
  }
  const event = record.event;
  switch (event.type) {
    case "pipeline.started":
      return { action: "Pipeline started", event_type: "running", progress: 0 };
    case "pipeline.resumed":
      return { action: "Pipeline resumed", event_type: "running", progress: 0 };
    case "pipeline.completed":
      return { action: "Pipeline completed", event_type: "completed", progress: 1 };
    case "pipeline.failed":
      return { action: "Pipeline failed", event_type: "failed", progress: 0 };
    case "pipeline.cancelled":
      return { action: "Pipeline cancelled", event_type: "cancelled", progress: 0 };
    case "stage.started":
    case "stage.completed":
    case "stage.progress": {
      const stageIndex = pipelineStages.indexOf(event.stage);
      const stageProgress = event.type === "stage.completed"
        ? 1
        : event.type === "stage.progress"
          ? event.progress
          : 0;
      return {
        action: event.type === "stage.progress" && event.detail !== undefined
          ? event.detail
          : event.stage.replaceAll("_", " "),
        event_type: "progress",
        progress: (stageIndex + stageProgress) / pipelineStages.length,
      };
    }
  }
}

export function registerIpcHandlers(dependencies: IpcHandlerDependencies): Registration {
  retryPendingCleanup(dependencies.ipcMain);
  const previous = registrations.get(dependencies.ipcMain);
  const registration = new HandlerRegistration(dependencies);
  const rollback = new Set<Dispose>();

  try {
    registration.attachUtilityIngress();
    for (const channel of channels) {
      const expected = previous?.routes.get(channel);
      const replacement = registration.routes.get(channel);
      if (
        replacement === undefined ||
        !dependencies.ipcMain.exchangeHandler(channel, expected, replacement)
      ) {
        throw new Error("route exchange failed");
      }
      rollback.add(() => {
        dependencies.ipcMain.exchangeHandler(channel, replacement, expected);
      });
    }
  } catch {
    registration.dispose();
    for (const action of [...rollback].reverse()) {
      try {
        action();
      } catch {
        retainCleanup(dependencies.ipcMain, action);
      }
    }
    throw new Error("IPC handler registration failed");
  }

  registration.activate();
  registrations.set(dependencies.ipcMain, registration);
  previous?.retireAfterReplacement();
  return registration;
}

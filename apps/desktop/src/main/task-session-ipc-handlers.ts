import { setTimeout as delay } from "node:timers/promises";

import {
  ipcContract,
  taskSessionGenerateHostRequestSchema,
  taskSessionIpcChannels,
  type TaskSessionApproveRequestV1,
  type TaskSessionCreationBudgetExpandRequestV1,
  type TaskSessionCreationNewIntentRequestV1,

  type TaskSessionCreationPolicyRequestV1,
  type TaskSessionCreationContinueRequestV1,
  type TaskSessionCreationEditRequestV1,
  type TaskSessionCreationUndoRequestV1,
  type TaskSessionCreationRedoRequestV1,
  type TaskSessionCreationConfirmReviewRequestV1,
  type TaskSessionCreationAssessmentRequestV1,
  type TaskSessionCreationSeriesAdoptionRequestV1,

  type TaskSessionCancelRequestV1,
  type TaskSessionCreateAgentRequestV1,
  type TaskSessionCreateManualRequestV1,
  type TaskSessionDeleteRequestV1,
  type TaskSessionDeleteResultV1,
  type TaskSessionDesktopErrorV1,
  type TaskSessionDetailViewV1,
  type TaskSessionGenerateRequestV1,
  type TaskSessionGenerateHostRequestV1,
  type TaskSessionGetRequestV1,
  type TaskSessionIpcChannel,
  type TaskSessionListRequestV1,
  type TaskSessionPageViewV1,
  type TaskSessionRejectRequestV1,
  type TaskSessionSendRequestV1,
  type TaskSessionSubscribeRequestV1,
  type TaskSessionSubscriptionEventV1,
  type TaskSessionUpdateRequestV1,
} from "@onepix/contracts";
import type { TaskSessionId } from "@onepix/domain";
import type { AgentDocumentImportService } from "./agent-document-import-service.js";

import type {
  IpcHandler,
  IpcInvokeEvent,
  IpcSender,
  SenderLifecycleAdapter,
} from "./ipc-handlers.js";
import {
  resolveTrustedSender,
  type CurrentFrameResolver,
  type TrustedSenderSnapshot,
} from "./sender-policy.js";
import { TaskSessionUtilityClientError } from "./task-session-utility-client.js";

export interface TaskSessionIpcClient {
  creationBudgetExpand(request: TaskSessionCreationBudgetExpandRequestV1, signal?: AbortSignal): Promise<TaskSessionDetailViewV1>;
  creationNewIntent(request: TaskSessionCreationNewIntentRequestV1, signal?: AbortSignal): Promise<TaskSessionDetailViewV1>;

  creationPolicy(request: TaskSessionCreationPolicyRequestV1, signal?: AbortSignal): Promise<TaskSessionDetailViewV1>;
  creationContinue(request: TaskSessionCreationContinueRequestV1, signal?: AbortSignal): Promise<TaskSessionDetailViewV1>;
  creationEdit(request: TaskSessionCreationEditRequestV1, signal?: AbortSignal): Promise<TaskSessionDetailViewV1>;
  creationUndo(request: TaskSessionCreationUndoRequestV1, signal?: AbortSignal): Promise<TaskSessionDetailViewV1>;
  creationRedo(request: TaskSessionCreationRedoRequestV1, signal?: AbortSignal): Promise<TaskSessionDetailViewV1>;
  creationAssessment(request:TaskSessionCreationAssessmentRequestV1,signal?:AbortSignal):Promise<TaskSessionDetailViewV1>;
  creationSeriesAdoption(request: TaskSessionCreationSeriesAdoptionRequestV1, signal?: AbortSignal): Promise<TaskSessionDetailViewV1>;
  creationConfirmReview(request: TaskSessionCreationConfirmReviewRequestV1, signal?: AbortSignal): Promise<TaskSessionDetailViewV1>;

  approve(
    request: TaskSessionApproveRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1>;
  cancel(
    request: TaskSessionCancelRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1>;
  createAgent(
    request: TaskSessionCreateAgentRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1>;
  createManual(
    request: TaskSessionCreateManualRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1>;
  delete(
    request: TaskSessionDeleteRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDeleteResultV1>;
  generate(
    request: TaskSessionGenerateHostRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1>;
  get(
    request: TaskSessionGetRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1>;
  list(
    request: TaskSessionListRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionPageViewV1>;
  reject(
    request: TaskSessionRejectRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1>;
  send(
    request: TaskSessionSendRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1>;
  subscribe(
    taskSessionId: TaskSessionId,
    listener: (event: TaskSessionSubscriptionEventV1) => void,
  ): () => void;
  update(
    request: TaskSessionUpdateRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1>;
}

export interface TaskSessionIpcHandlerDependencies {
  readonly documentImport?: Pick<AgentDocumentImportService, "admitTaskGenerateRequest">;
  readonly previewAccess?: {authorize(ref: import("@onepix/domain").PreviewRef):Promise<void>};
  readonly appOrigin: string;
  readonly client: TaskSessionIpcClient;
  readonly frameResolver: CurrentFrameResolver;
  readonly onTitleSaved?: (detail: TaskSessionDetailViewV1) => void;
  readonly senderLifecycle: SenderLifecycleAdapter;
}

interface ActiveSubscription {
  readonly dispose: readonly (() => void)[];
  readonly frame: TrustedSenderSnapshot;
  readonly sender: IpcSender;
  readonly taskSessionId: TaskSessionId;
}

class TaskSessionIpcFailure extends Error {
  readonly code: TaskSessionDesktopErrorV1["code"];
  readonly retryable: boolean;

  constructor(code: TaskSessionDesktopErrorV1["code"], retryable: boolean) {
    super("Task session IPC request failed");
    this.code = code;
    this.retryable = retryable;
  }
}

export class TaskSessionIpcHandlers {
  readonly #dependencies: TaskSessionIpcHandlerDependencies;
  readonly #subscriptions = new Map<IpcSender, ActiveSubscription>();
  readonly routes: ReadonlyMap<TaskSessionIpcChannel, IpcHandler>;
  #active = false;

  constructor(dependencies: TaskSessionIpcHandlerDependencies) {
    this.#dependencies = dependencies;
    this.routes = new Map(Object.values(taskSessionIpcChannels).map((channel) => [
      channel,
      (event: IpcInvokeEvent, request: unknown) => this.#handle(channel, event, request),
    ]));
  }

  activate(): void {
    this.#active = true;
  }

  activeSubscriptions(): number {
    return this.#subscriptions.size;
  }

  dispose(): void {
    this.#active = false;
    for (const sender of [...this.#subscriptions.keys()]) this.#clearSubscription(sender);
  }

  async #handle(
    channel: TaskSessionIpcChannel,
    event: IpcInvokeEvent,
    request: unknown,
  ): Promise<unknown> {
    if (!this.#active) return failure(channel, "unavailable", true);
    const trusted = this.#trusted(event);
    if (trusted === undefined) return failure(channel, "untrusted_sender", false);
    const parsed = ipcContract[channel].request.safeParse(request);
    if (!parsed.success) return failure(channel, "invalid_request", false);
    const controller = new AbortController();
    const abort = () => controller.abort(new DOMException("Renderer detached", "AbortError"));
    const disposers = [
      this.#dependencies.senderLifecycle.onDestroyed(trusted.sender, abort),
      this.#dependencies.senderLifecycle.onNavigated(trusted.sender, abort),
    ];
    try {
      if (
        this.#dependencies.senderLifecycle.isDestroyed(trusted.sender) ||
        !this.#isCurrentFrame(trusted.frame)
      ) {
        throw new TaskSessionIpcFailure("untrusted_sender", false);
      }
      const value = await this.#dispatch(
        channel,
        parsed.data,
        trusted.sender,
        trusted.frame,
        controller.signal,
      );
      controller.signal.throwIfAborted();
      if (!this.#active || !this.#isCurrentFrame(trusted.frame)) {
        throw new TaskSessionIpcFailure("unavailable", true);
      }
      const response = ipcContract[channel].response.safeParse({ ok: true, value });
      return response.success ? response.data : failure(channel, "internal_error", false);
    } catch (error) {
      const normalized = normalizeFailure(error);
      return failure(channel, normalized.code, normalized.retryable);
    } finally {
      for (const dispose of disposers) safeDispose(dispose);
    }
  }

  async #dispatch(
    channel: TaskSessionIpcChannel,
    request: unknown,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    signal: AbortSignal,
  ): Promise<unknown> {
    switch (channel) {
      case taskSessionIpcChannels.creationBudgetExpand:
        return this.#dependencies.client.creationBudgetExpand(request as TaskSessionCreationBudgetExpandRequestV1, signal);
      case taskSessionIpcChannels.creationNewIntent:
        return this.#dependencies.client.creationNewIntent(request as TaskSessionCreationNewIntentRequestV1, signal);

      case taskSessionIpcChannels.creationPolicy:
        return this.#dependencies.client.creationPolicy(request as TaskSessionCreationPolicyRequestV1, signal);
      case taskSessionIpcChannels.creationContinue:
        return this.#dependencies.client.creationContinue(request as TaskSessionCreationContinueRequestV1, signal);
      case taskSessionIpcChannels.creationEdit:
        return this.#dependencies.client.creationEdit(request as TaskSessionCreationEditRequestV1, signal);
      case taskSessionIpcChannels.creationUndo:
        return this.#dependencies.client.creationUndo(request as TaskSessionCreationUndoRequestV1, signal);
      case taskSessionIpcChannels.creationRedo:
        return this.#dependencies.client.creationRedo(request as TaskSessionCreationRedoRequestV1, signal);
      case taskSessionIpcChannels.creationAssessment:
        return this.#dependencies.client.creationAssessment(request as TaskSessionCreationAssessmentRequestV1,signal);
      case taskSessionIpcChannels.creationSeriesAdoption:
        return this.#dependencies.client.creationSeriesAdoption(request as TaskSessionCreationSeriesAdoptionRequestV1, signal);
      case taskSessionIpcChannels.creationConfirmReview:
        return this.#dependencies.client.creationConfirmReview(request as TaskSessionCreationConfirmReviewRequestV1, signal);

      case taskSessionIpcChannels.approve:
        return this.#dependencies.client.approve(request as TaskSessionApproveRequestV1, signal);
      case taskSessionIpcChannels.cancel:
        return this.#dependencies.client.cancel(request as TaskSessionCancelRequestV1, signal);
      case taskSessionIpcChannels.createAgent:
        return this.#dependencies.client.createAgent(
          request as TaskSessionCreateAgentRequestV1,
          signal,
        );
      case taskSessionIpcChannels.createManual:
        return this.#dependencies.client.createManual(
          request as TaskSessionCreateManualRequestV1,
          signal,
        );
      case taskSessionIpcChannels.delete:
        return this.#dependencies.client.delete(request as TaskSessionDeleteRequestV1, signal);
      case taskSessionIpcChannels.generate: {
        const generate = request as TaskSessionGenerateRequestV1;
        const admission = this.#dependencies.documentImport;
        if (!admission) throw new TaskSessionIpcFailure("unavailable", false);
        const task = await this.#dependencies.client.get({
          schema_version: 1, task_session_id: generate.task_session_id,
        }, signal);
        if (task.task_session_id !== generate.task_session_id) {
          throw new TaskSessionIpcFailure("invalid_request", false);
        }
        const selection = await admission.admitTaskGenerateRequest({
          generate,
          workspace: {
            display_title: task.display_title,
            output_policy: task.output_policy,
            ...(task.project_id ? { project_id: task.project_id } : {}),
          },
        }, signal);
        signal.throwIfAborted();
        if (!this.#active || !this.#isCurrentFrame(frame)) {
          throw new TaskSessionIpcFailure("unavailable", false);
        }
        return this.#dependencies.client.generate(taskSessionGenerateHostRequestSchema.parse({
          ...generate, host_selection: selection,
        }), signal);
      }
      case taskSessionIpcChannels.get: {
        const detail=await this.#dependencies.client.get(request as TaskSessionGetRequestV1, signal);
        if(detail.creation_preview){
          if(!this.#dependencies.previewAccess)throw new TaskSessionIpcFailure("unavailable",false);
          await this.#dependencies.previewAccess.authorize(detail.creation_preview);
        }
        return detail;
      }
      case taskSessionIpcChannels.list:
        return this.#dependencies.client.list(request as TaskSessionListRequestV1, signal);
      case taskSessionIpcChannels.reject:
        return this.#dependencies.client.reject(request as TaskSessionRejectRequestV1, signal);
      case taskSessionIpcChannels.send:
        return this.#dependencies.client.send(request as TaskSessionSendRequestV1, signal);
      case taskSessionIpcChannels.update: {
        const update = request as TaskSessionUpdateRequestV1;
        const detail = await this.#dependencies.client.update(update, signal);
        if (update.display_title !== undefined && detail.display_title === update.display_title) {
          try { this.#dependencies.onTitleSaved?.(detail); } catch { /* The title is already saved. */ }
        }
        return detail;
      }
      case taskSessionIpcChannels.subscribe: {
        const id = (request as TaskSessionSubscribeRequestV1).task_session_id;
        const subscription = this.#replaceSubscription(sender, frame, id);
        const current = () => this.#subscriptions.get(sender) === subscription;
        const read = () => this.#dependencies.client.get({
          conversation_page_size: 50, schema_version: 1, task_session_id: id,
        }, signal);
        try {
          // The Preload listener closes on a failed handshake. Keep this same
          // observer attached while retrying only the initial read, once.
          const detail = await read().catch(async error => {
            if (!current() || !(error instanceof TaskSessionUtilityClientError) || !error.retryable ||
                !["conflict", "storage_error", "unavailable"].includes(error.code)) throw error;
            await delay(80, undefined, { signal });
            if (!current() || !this.#isCurrentFrame(frame)) throw new TaskSessionIpcFailure("cancelled", false);
            return read();
          });
          if (detail.task_session_id !== id) throw new TaskSessionIpcFailure("invalid_request", false);
          return detail;
        } catch (error) {
          if (current()) this.#clearSubscription(sender);
          if (error instanceof TaskSessionUtilityClientError) throw new TaskSessionIpcFailure(error.code, error.retryable);
          throw error;
        }
      }
    }
  }

  #replaceSubscription(
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    taskSessionId: TaskSessionId,
  ): ActiveSubscription {
    this.#clearSubscription(sender);
    const clear = () => this.#clearSubscription(sender);
    const subscription: ActiveSubscription = {
      dispose: [],
      frame,
      sender,
      taskSessionId,
    };
    const disposers = subscription.dispose as (() => void)[];
    try {
      disposers.push(
        this.#dependencies.client.subscribe(taskSessionId, (event) => {
          const current = this.#subscriptions.get(sender);
          if (
            current !== subscription ||
            event.task_session_id !== taskSessionId ||
            !this.#isCurrentFrame(frame)
          ) return;
          try {
            sender.send(taskSessionIpcChannels.subscribe, event);
          } catch {
            clear();
          }
        }),
        this.#dependencies.senderLifecycle.onDestroyed(sender, clear),
        this.#dependencies.senderLifecycle.onNavigated(sender, clear),
      );
      this.#subscriptions.set(sender, subscription);
      return subscription;
    } catch {
      for (const dispose of disposers.reverse()) safeDispose(dispose);
      throw new TaskSessionIpcFailure("unavailable", true);
    }
  }

  #clearSubscription(sender: IpcSender): void {
    const current = this.#subscriptions.get(sender);
    if (current === undefined) return;
    this.#subscriptions.delete(sender);
    for (const dispose of [...current.dispose].reverse()) safeDispose(dispose);
  }

  #trusted(event: IpcInvokeEvent): {
    readonly frame: TrustedSenderSnapshot;
    readonly sender: IpcSender;
  } | undefined {
    let sender: IpcSender | undefined;
    let senderFrame: unknown;
    try {
      sender = event.sender;
      senderFrame = event.senderFrame;
      if (typeof sender?.send !== "function") return undefined;
    } catch {
      return undefined;
    }
    const frame = resolveTrustedSender(
      senderFrame,
      this.#dependencies.appOrigin,
      this.#dependencies.frameResolver,
    );
    return sender === undefined || frame === undefined ? undefined : { frame, sender };
  }

  #isCurrentFrame(snapshot: TrustedSenderSnapshot): boolean {
    const current = resolveTrustedSender(
      snapshot.frame,
      this.#dependencies.appOrigin,
      this.#dependencies.frameResolver,
    );
    return current !== undefined &&
      current.frameToken === snapshot.frameToken &&
      current.processId === snapshot.processId &&
      current.routingId === snapshot.routingId;
  }
}

function failure(
  channel: TaskSessionIpcChannel,
  code: TaskSessionDesktopErrorV1["code"],
  retryable: boolean,
): unknown {
  return ipcContract[channel].response.parse({ error: { code, retryable }, ok: false });
}

function normalizeFailure(error: unknown): TaskSessionIpcFailure {
  if (error instanceof TaskSessionIpcFailure) return error;
  if (error instanceof DOMException && error.name === "AbortError") {
    return new TaskSessionIpcFailure("cancelled", true);
  }
  const code = error !== null && typeof error === "object" && "code" in error
    ? Reflect.get(error, "code")
    : undefined;
  if (typeof code === "string") {
    if (code.includes("CONFLICT") || code === "conflict") {
      return new TaskSessionIpcFailure("conflict", true);
    }
    if (code.includes("NOT_FOUND") || code === "not_found") {
      return new TaskSessionIpcFailure("not_found", false);
    }
    if (code.includes("storage") || code.includes("record")) {
      return new TaskSessionIpcFailure("storage_error", true);
    }
  }
  return new TaskSessionIpcFailure("internal_error", true);
}

function safeDispose(dispose: () => void): void {
  try {
    dispose();
  } catch {
    // Subscription teardown remains idempotent.
  }
}

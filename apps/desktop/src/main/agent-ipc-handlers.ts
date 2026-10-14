import {
  agentDocumentViewSchema,
  agentPlanRequestHostSchema,
  agentPlanningSubmittedRequestSchema,
  type AgentDocumentImportIpcV1,
  type AgentPlanRequestHostV1,
  agentIpcChannels,
  ipcContract,
  type AgentApprovalDecisionV1,
  type AgentActivityForTaskRequestV1,
  type AgentActivitySnapshotViewV1,
  type AgentCurrentSessionValueV1,
  type AgentCurrentSessionRequestV1,
  type AgentCurrentHostRequestV1,
  type AgentDesktopErrorV1,
  type AgentDocumentRemoveRequestV1,
  type AgentIpcChannel,
  type AgentPlanRequestIpcV1,
  type AgentRejectRequestV1,
  type AgentSessionRequestV1,
  type AgentSessionViewV1,
  type AgentSubscriptionEventV1,
} from "@onepix/contracts";
import type { AgentDocumentImportService } from "./agent-document-import-service.js";
import { planningAttachmentImportFailureCodeSchema } from "@onepix/agent-contracts";
import { canonicalCreationValue } from "@onepix/application";

import { AgentUtilityClientError } from "./agent-utility-client.js";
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

export interface AgentIpcClient {
  activityForTask(
    request: AgentActivityForTaskRequestV1,
    signal?: AbortSignal,
  ): Promise<AgentActivitySnapshotViewV1 | null>;
  approveAndStart(
    request: AgentApprovalDecisionV1,
    signal?: AbortSignal,
  ): Promise<AgentSessionViewV1>;
  cancel(request: AgentSessionRequestV1, signal?: AbortSignal): Promise<AgentSessionViewV1>;
  current(signal?: AbortSignal, request?: AgentCurrentHostRequestV1): Promise<AgentCurrentSessionValueV1>;
  onGenerationDisposed(listener: () => void): () => void;
  plan(request: AgentPlanRequestHostV1, signal?: AbortSignal): Promise<AgentSessionViewV1>;
  reject(request: AgentRejectRequestV1, signal?: AbortSignal): Promise<AgentSessionViewV1>;
  removeDocument(request: AgentDocumentRemoveRequestV1, signal?: AbortSignal): Promise<void>;
  subscribe(listener: (event: AgentSubscriptionEventV1) => void): () => void;
}

export interface AgentIpcHandlerDependencies {
  readonly appOrigin: string;
  readonly client: AgentIpcClient;
  readonly documentImport: Pick<AgentDocumentImportService,
    "beginDraft" | "importSelectedDocument" | "importProjectDocument" | "admitPlanningRequest" | "recoverPlanningControls">;
  readonly frameResolver: CurrentFrameResolver;
  readonly onExecutionStarted?: (
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    session: AgentSessionViewV1,
  ) => void;
  readonly senderLifecycle: SenderLifecycleAdapter;
}

interface ActiveSubscription {
  readonly disposers: (() => void)[];
  readonly frame: TrustedSenderSnapshot;
  readonly ownerToken: string;
  readonly queue: AgentSubscriptionEventV1[];
  readonly sender: IpcSender;
  readonly sessionId: string;
  ready: boolean;
}

class AgentIpcFailure extends Error {
  readonly code: AgentDesktopErrorV1["code"];
  readonly retryable: boolean;

  constructor(code: AgentDesktopErrorV1["code"], retryable: boolean) {
    super("Agent IPC request failed");
    this.code = code;
    this.retryable = retryable;
  }
}

export class AgentIpcHandlers {
  readonly #dependencies: AgentIpcHandlerDependencies;
  readonly routes: ReadonlyMap<AgentIpcChannel, IpcHandler>;
  #active = false;
  #subscription: ActiveSubscription | undefined;

  constructor(dependencies: AgentIpcHandlerDependencies) {
    this.#dependencies = dependencies;
    this.routes = new Map(Object.values(agentIpcChannels).map((channel) => [
      channel,
      (event: IpcInvokeEvent, request: unknown) => this.#handle(channel, event, request),
    ]));
  }

  activate(): void {
    this.#active = true;
  }

  activeSubscriptions(): number {
    return this.#subscription === undefined ? 0 : 1;
  }

  dispose(): void {
    this.#active = false;
    this.#clearSubscription();
  }

  async #handle(
    channel: AgentIpcChannel,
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
    let disposers: (() => void)[] = [];
    try {
      disposers = [
        this.#dependencies.senderLifecycle.onDestroyed(trusted.sender, abort),
        this.#dependencies.senderLifecycle.onNavigated(trusted.sender, abort),
      ];
      if (
        this.#dependencies.senderLifecycle.isDestroyed(trusted.sender) ||
        !this.#isCurrentFrame(trusted.frame)
      ) {
        throw new AgentIpcFailure("untrusted_sender", false);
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
        throw new AgentIpcFailure("interrupted", true);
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
    channel: AgentIpcChannel,
    request: unknown,
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    signal: AbortSignal,
  ): Promise<unknown> {
    switch (channel) {
      case agentIpcChannels.activityForTask:
        return this.#dependencies.client.activityForTask(
          request as AgentActivityForTaskRequestV1,
          signal,
        );
      case agentIpcChannels.plan: {
        const submitted = request as AgentPlanRequestIpcV1;
        if (submitted.planning === undefined) {
          throw new AgentIpcFailure("invalid_request", false);
        }
        const { planning, ...original } = submitted;
        const originalRequest = agentPlanningSubmittedRequestSchema.parse(original);
        const owner = await this.#dependencies.documentImport.beginDraft({
          workspace: submitted.workspace,
          ...(submitted.task_session_id ? { task_session_id: submitted.task_session_id } : {}),
          ...(planning.owner ? { owner: planning.owner } : {}),
        }, signal);
        const selection = await this.#dependencies.documentImport.admitPlanningRequest({
          owner,
          plan_operation_id: planning.plan_operation_id,
          receipts: planning.receipts,
          original_request: originalRequest,
        }, signal);
        signal.throwIfAborted();
        if (!this.#isCurrentFrame(frame)) {
          throw new AgentIpcFailure("untrusted_sender", false);
        }
        const hostRequest = agentPlanRequestHostSchema.parse({
          ...originalRequest,
          host_selection: selection,
        });
        const result = await this.#dependencies.client.plan(hostRequest, signal);
        signal.throwIfAborted();
        const retained = await this.#dependencies.documentImport.admitPlanningRequest({
          owner,
          plan_operation_id: planning.plan_operation_id,
          receipts: planning.receipts,
          original_request: originalRequest,
        }, signal);
        if (canonicalCreationValue(retained) !== canonicalCreationValue(selection)) {
          throw new AgentIpcFailure("operation_unknown", false);
        }
        signal.throwIfAborted();
        if (!this.#isCurrentFrame(frame)) {
          throw new AgentIpcFailure("untrusted_sender", false);
        }
        return result;
      }
      case agentIpcChannels.cancel:
        return this.#dependencies.client.cancel(request as AgentSessionRequestV1, signal);
      case agentIpcChannels.sessionCurrent: {
        const control = request as AgentCurrentSessionRequestV1;
        const planningRecovery = control.planning
          ? await this.#dependencies.documentImport.recoverPlanningControls(control.planning, signal)
          : undefined;
        const current = await this.#dependencies.client.current(signal, planningRecovery ? {
          host_selections: planningRecovery.plans.flatMap(plan => plan.status === "admitted" ? [plan.selection] : []),
        } : undefined);
        signal.throwIfAborted();
        if (control.planning && canonicalCreationValue(await this.#dependencies.documentImport.recoverPlanningControls(control.planning, signal)) !== canonicalCreationValue(planningRecovery)) {
          throw new AgentIpcFailure("interrupted", false);
        }
        if (!planningRecovery) return current;
        const planningStates = planningRecovery.plans.map(plan => {
          const actual = current.planning_states?.find(state =>
            state.owner_id === planningRecovery.owner.owner_id && state.plan_operation_id === plan.plan_operation_id);
          return plan.status === "admitted" && actual ? actual : {
            owner_id: planningRecovery.owner.owner_id, plan_operation_id: plan.plan_operation_id, status: "unknown" as const,
          };
        });
        const latest = planningStates.at(-1);
        return {
          ...current,
          session: latest?.status === "available" ? latest.session : null,
          planning_recovery: planningRecovery,
          planning_states: planningStates,
        };
      }
      case agentIpcChannels.approveAndStart:
        return this.#dependencies.client.approveAndStart(
          request as AgentApprovalDecisionV1,
          signal,
        );
      case agentIpcChannels.reject:
        return this.#dependencies.client.reject(request as AgentRejectRequestV1, signal);
      case agentIpcChannels.documentImport: {
        const control = request as AgentDocumentImportIpcV1;
        const owner = await this.#dependencies.documentImport.beginDraft({
          workspace: control.workspace,
          ...(control.task_session_id ? { task_session_id: control.task_session_id } : {}),
          ...(control.owner ? { owner: control.owner } : {}),
        }, signal);
        const imported = await this.#dependencies.documentImport.importSelectedDocument(
          { owner, operation_id: control.operation_id }, signal,
        );
        if (imported === undefined) throw new AgentIpcFailure("cancelled", false);
        return agentDocumentViewSchema.parse({
          display_label: imported.display_label,
          document_id: imported.document_id,
          scope: imported.scope === "user:global"
            ? { kind: "user", id: "global" }
            : { kind: "project", id: imported.scope.slice("project:".length) },
          source_sha256: imported.source_sha256,
          attachment: {
            owner,
            operation_id: imported.receipt.operation_id,
            receipt_digest: imported.receipt.receipt_digest,
          },
        });
      }
      case agentIpcChannels.documentRemove:
        await this.#dependencies.client.removeDocument(
          request as AgentDocumentRemoveRequestV1,
          signal,
        );
        return {};
      case agentIpcChannels.subscribe: {
        const ownership = request as AgentSessionRequestV1;
        const subscription = this.#prepareSubscription(sender, frame, ownership);
        try {
          const current = await this.#dependencies.client.current(signal);
          if (
            current.session === null ||
            current.session.agent_session_id !== ownership.agent_session_id ||
            current.session.owner_token !== ownership.owner_token
          ) {
            throw new AgentIpcFailure("denied", false);
          }
          this.#notifyExecutionStarted(sender, frame, current.session);
          this.#resumeSubscription(subscription);
          return current.session;
        } catch (error) {
          if (this.#subscription === subscription && !subscription.ready) {
            this.#clearSubscription();
          }
          throw error;
        }
      }
    }
  }

  #prepareSubscription(
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    ownership: AgentSessionRequestV1,
  ): ActiveSubscription {
    const current = this.#subscription;
    if (current !== undefined) {
      const sameRenderer =
        current.sender === sender &&
        current.frame.frameToken === frame.frameToken &&
        current.frame.processId === frame.processId &&
        current.frame.routingId === frame.routingId;
      if (
        sameRenderer &&
        current.sessionId === ownership.agent_session_id &&
        current.ownerToken === ownership.owner_token
      ) {
        return current;
      }
      if (!sameRenderer) throw new AgentIpcFailure("denied", false);
      this.#clearSubscription();
    }
    const subscription: ActiveSubscription = {
      disposers: [],
      frame,
      ownerToken: ownership.owner_token,
      queue: [],
      ready: false,
      sender,
      sessionId: ownership.agent_session_id,
    };
    const clear = () => {
      if (this.#subscription === subscription) this.#clearSubscription();
    };
    try {
      this.#subscription = subscription;
      subscription.disposers.push(
        this.#dependencies.client.subscribe((event) => {
          const eventSessionId = subscriptionEventSessionId(event);
          if (
            this.#subscription !== subscription ||
            eventSessionId !== subscription.sessionId ||
            ("session" in event && event.session.owner_token !== subscription.ownerToken)
          ) {
            return;
          }
          if ("session" in event) {
            this.#notifyExecutionStarted(sender, frame, event.session);
          }
          if (!subscription.ready) {
            if (subscription.queue.length >= 64) subscription.queue.shift();
            subscription.queue.push(event);
            return;
          }
          this.#sendSubscriptionEvent(subscription, event);
        }),
        this.#dependencies.client.onGenerationDisposed(clear),
        this.#dependencies.senderLifecycle.onDestroyed(sender, clear),
        this.#dependencies.senderLifecycle.onNavigated(sender, clear),
      );
      if (
        this.#dependencies.senderLifecycle.isDestroyed(sender) ||
        !this.#isCurrentFrame(frame)
      ) {
        throw new AgentIpcFailure("interrupted", true);
      }
    } catch (error) {
      if (this.#subscription === subscription) this.#subscription = undefined;
      for (const dispose of subscription.disposers.reverse()) safeDispose(dispose);
      throw error;
    }
    return subscription;
  }

  #resumeSubscription(subscription: ActiveSubscription): void {
    if (this.#subscription !== subscription) return;
    subscription.ready = true;
    while (subscription.queue.length > 0 && this.#subscription === subscription) {
      this.#sendSubscriptionEvent(subscription, subscription.queue.shift()!);
    }
  }

  #sendSubscriptionEvent(
    subscription: ActiveSubscription,
    event: AgentSubscriptionEventV1,
  ): void {
    try {
      subscription.sender.send(agentIpcChannels.subscribe, event);
    } catch {
      if (this.#subscription === subscription) this.#clearSubscription();
    }
  }

  #clearSubscription(): void {
    const current = this.#subscription;
    this.#subscription = undefined;
    if (current === undefined) return;
    for (const dispose of current.disposers.reverse()) safeDispose(dispose);
  }

  #notifyExecutionStarted(
    sender: IpcSender,
    frame: TrustedSenderSnapshot,
    session: AgentSessionViewV1,
  ): void {
    if (session.status !== "started" || session.pipeline_task_id === undefined) return;
    try {
      this.#dependencies.onExecutionStarted?.(sender, frame, session);
    } catch {
      // Projection ownership can be retried when Renderer subscribes again.
    }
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
}

function subscriptionEventSessionId(event: AgentSubscriptionEventV1): string {
  if ("session" in event) return event.session.agent_session_id;
  if ("event" in event) return event.event.agent_session_id;
  return event.activity.agent_session_id;
}

function failure(
  channel: AgentIpcChannel,
  code: AgentDesktopErrorV1["code"],
  retryable: boolean,
): unknown {
  return ipcContract[channel].response.parse({ error: { code, retryable }, ok: false });
}

function normalizeFailure(error: unknown): AgentIpcFailure {
  if (error instanceof AgentIpcFailure) return error;
  if (error instanceof AgentUtilityClientError) {
    return new AgentIpcFailure(error.code, error.retryable);
  }
  if (error instanceof DOMException && error.name === "AbortError") {
    return new AgentIpcFailure("cancelled", true);
  }
  const code = error !== null && typeof error === "object" && "code" in error
    ? Reflect.get(error, "code")
    : undefined;
  const identity = typeof code === "string" ? code : error instanceof Error ? error.message : undefined;
  if (identity && ["planning_attachment_import_unknown", "planning_attachment_control_unknown", "planning_original_submission_unknown", "planning_original_session_unknown", "planning_attachment_draft_pending"].includes(identity)) {
    return new AgentIpcFailure("operation_unknown", false);
  }
  if (planningAttachmentImportFailureCodeSchema.safeParse(code).success) {
    return new AgentIpcFailure("document_invalid", false);
  }
  if (typeof code === "string" && (
    code.includes("document") || code.includes("resource_grant") || code.includes("binary")
  )) {
    return new AgentIpcFailure("document_invalid", false);
  }
  return new AgentIpcFailure("internal_error", true);
}

function safeDispose(dispose: () => void): void {
  try {
    dispose();
  } catch {
    // The owned listener is already inactive.
  }
}

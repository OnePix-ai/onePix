import {
  agentIpcChannels,
  agentSubscriptionEventSchema,
  ipcContract,
  type AgentApprovalDecisionV1,
  type AgentActivityForTaskRequestV1,
  type AgentActivitySnapshotViewV1,
  type AgentCurrentSessionValueV1,
  type AgentCurrentSessionRequestV1,
  type AgentDocumentImportIpcV1,
  type AgentDocumentRemoveRequestV1,
  type AgentDocumentViewV1,
  type AgentIpcChannel,
  type AgentPlanRequestIpcV1,
  type AgentRejectRequestV1,
  type AgentSessionRequestV1,
  type AgentSessionViewV1,
  type AgentSubscriptionEventV1,
} from "@onepix/contracts";

import type { IpcRendererPort } from "./ipc-renderer-port.js";

export interface AgentApi {
  activityForTask(
    taskId: AgentActivityForTaskRequestV1["task_id"],
  ): Promise<AgentActivitySnapshotViewV1 | null>;
  approveAndStart(request: AgentApprovalDecisionV1): Promise<AgentSessionViewV1>;
  cancel(request: AgentSessionRequestV1): Promise<AgentSessionViewV1>;
  current(request?: AgentCurrentSessionRequestV1): Promise<AgentCurrentSessionValueV1>;
  importDocument(request: AgentDocumentImportIpcV1): Promise<AgentDocumentViewV1>;
  plan(request: AgentPlanRequestIpcV1): Promise<AgentSessionViewV1>;
  reject(request: AgentRejectRequestV1): Promise<AgentSessionViewV1>;
  removeDocument(request: AgentDocumentRemoveRequestV1): Promise<void>;
  subscribe(listener: (event: AgentRendererSubscriptionEventV1) => void): () => void;
}

export interface AgentReconciliationEventV1 {
  readonly current: AgentCurrentSessionValueV1;
  readonly schema_version: 1;
}

export type AgentRendererSubscriptionEventV1 =
  | AgentSubscriptionEventV1
  | AgentReconciliationEventV1;

export class AgentApiError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, retryable: boolean) {
    super("Agent request failed");
    this.code = code;
    this.name = "AgentApiError";
    this.retryable = retryable;
  }
}

export function createAgentApi(port: IpcRendererPort): AgentApi {
  const invoke = async (channel: AgentIpcChannel, request: unknown): Promise<unknown> => {
    const parsedRequest = ipcContract[channel].request.safeParse(request);
    if (!parsedRequest.success) throw new AgentApiError("invalid_request", false);
    let rawResponse: unknown;
    try {
      rawResponse = await port.invoke(channel, parsedRequest.data);
    } catch {
      throw new AgentApiError("unavailable", true);
    }
    const response = ipcContract[channel].response.safeParse(rawResponse);
    if (!response.success) throw new AgentApiError("invalid_response", false);
    if (!response.data.ok) {
      throw new AgentApiError(response.data.error.code, response.data.error.retryable);
    }
    return response.data.value;
  };

  const listeners = new Set<(event: AgentRendererSubscriptionEventV1) => void>();
  const queue: AgentSubscriptionEventV1[] = [];
  let boundKey: string | undefined;
  let disposeNative: (() => void) | undefined;
  let disposeTeardown: (() => void) | undefined;
  let generation = 0;
  let ready = false;

  const deactivate = (): void => {
    generation += 1;
    ready = false;
    boundKey = undefined;
    queue.length = 0;
    listeners.clear();
    const native = disposeNative;
    disposeNative = undefined;
    const teardown = disposeTeardown;
    disposeTeardown = undefined;
    safeDispose(native);
    safeDispose(teardown);
  };

  const flush = (): void => {
    if (!ready) return;
    while (queue.length > 0) {
      const event = queue.shift()!;
      for (const listener of [...listeners]) notify(listener, event);
    }
  };

  const bind = async (session: AgentSessionViewV1): Promise<void> => {
    if (listeners.size === 0) return;
    const key = `${session.agent_session_id}:${session.owner_token}`;
    if (boundKey === key && ready) return;
    const currentGeneration = generation;
    ready = false;
    try {
      await invoke(agentIpcChannels.subscribe, {
        agent_session_id: session.agent_session_id,
        owner_token: session.owner_token,
      });
      if (generation !== currentGeneration || listeners.size === 0) return;
      boundKey = key;
      ready = true;
      flush();
      try {
        const current = await invoke(
          agentIpcChannels.sessionCurrent,
          {},
        ) as AgentCurrentSessionValueV1;
        if (
          generation === currentGeneration &&
          boundKey === key &&
          current.session?.agent_session_id === session.agent_session_id &&
          current.session.owner_token === session.owner_token
        ) {
          const event: AgentReconciliationEventV1 = Object.freeze({
            current,
            schema_version: 1,
          });
          for (const listener of [...listeners]) notify(listener, event);
        }
      } catch {
        // Live delivery remains active; a later snapshot can reconcile this best-effort read.
      }
    } catch {
      if (generation === currentGeneration) queue.length = 0;
    }
  };

  const invokeSession = async (
    channel: AgentIpcChannel,
    request: unknown,
  ): Promise<AgentSessionViewV1> => {
    const session = await invoke(channel, request) as AgentSessionViewV1;
    void bind(session);
    return session;
  };

  const subscribe = (
    listener: (event: AgentRendererSubscriptionEventV1) => void,
  ): (() => void) => {
    if (typeof listener !== "function") throw new AgentApiError("invalid_request", false);
    listeners.add(listener);
    if (disposeNative === undefined) {
      generation += 1;
      const currentGeneration = generation;
      const receive = (value: unknown): void => {
        const parsed = agentSubscriptionEventSchema.safeParse(value);
        if (!parsed.success || generation !== currentGeneration) return;
        if (queue.length >= 64) queue.shift();
        queue.push(parsed.data);
        flush();
      };
      try {
        disposeNative = port.subscribe(agentIpcChannels.subscribe, receive);
        disposeTeardown = port.onTeardown?.(deactivate);
      } catch {
        deactivate();
        throw new AgentApiError("unavailable", true);
      }
      void invoke(agentIpcChannels.sessionCurrent, {}).then((current) => {
        const session = (current as AgentCurrentSessionValueV1).session;
        if (session !== null) return bind(session);
      }).catch(() => undefined);
    }
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      listeners.delete(listener);
      if (listeners.size === 0) deactivate();
    };
  };

  return Object.freeze({
    activityForTask: (taskId: AgentActivityForTaskRequestV1["task_id"]) =>
      invoke(agentIpcChannels.activityForTask, { task_id: taskId }) as
        Promise<AgentActivitySnapshotViewV1 | null>,
    approveAndStart: (request: AgentApprovalDecisionV1) =>
      invokeSession(agentIpcChannels.approveAndStart, request),
    cancel: (request: AgentSessionRequestV1) =>
      invokeSession(agentIpcChannels.cancel, request),
    current: async (request: AgentCurrentSessionRequestV1 = {}) => {
      const current = await invoke(
        agentIpcChannels.sessionCurrent,
        request,
      ) as AgentCurrentSessionValueV1;
      if (current.session !== null) void bind(current.session);
      return current;
    },
    importDocument: (request: AgentDocumentImportIpcV1) =>
      invoke(agentIpcChannels.documentImport, request) as Promise<AgentDocumentViewV1>,
    plan: (request: AgentPlanRequestIpcV1) => invokeSession(agentIpcChannels.plan, request),
    reject: (request: AgentRejectRequestV1) => invokeSession(agentIpcChannels.reject, request),
    removeDocument: async (request: AgentDocumentRemoveRequestV1) => {
      await invoke(agentIpcChannels.documentRemove, request);
    },
    subscribe,
  });
}

function notify(
  listener: (event: AgentRendererSubscriptionEventV1) => void,
  event: AgentRendererSubscriptionEventV1,
): void {
  try {
    Promise.resolve(listener(event)).catch(() => undefined);
  } catch {
    // Renderer listeners cannot break the closed bridge.
  }
}

function safeDispose(dispose: (() => void) | undefined): void {
  try {
    dispose?.();
  } catch {
    // Listener teardown remains idempotent.
  }
}

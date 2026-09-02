import {
  ipcContract,
  taskSessionIpcChannels,
  taskSessionSubscriptionEventSchema,
  type TaskSessionApproveRequestV1,
  type TaskSessionCancelRequestV1,
  type TaskSessionCreateAgentRequestV1,
  type TaskSessionCreateManualRequestV1,
  type TaskSessionDeleteRequestV1,
  type TaskSessionDeleteResultV1,
  type TaskSessionDetailViewV1,
  type TaskSessionGenerateRequestV1,
  type TaskSessionGetRequestV1,
  type TaskSessionIpcChannel,
  type TaskSessionListRequestV1,
  type TaskSessionPageViewV1,
  type TaskSessionRejectRequestV1,
  type TaskSessionSendRequestV1,
  type TaskSessionSubscriptionEventV1,
  type TaskSessionUpdateRequestV1,
} from "@onepix/contracts";
import type { TaskSessionId } from "@onepix/domain";

import type { IpcRendererPort } from "./ipc-renderer-port.js";

export interface TaskSessionApi {
  approve(request: TaskSessionApproveRequestV1): Promise<TaskSessionDetailViewV1>;
  cancel(request: TaskSessionCancelRequestV1): Promise<TaskSessionDetailViewV1>;
  createAgent(request: TaskSessionCreateAgentRequestV1): Promise<TaskSessionDetailViewV1>;
  createManual(request: TaskSessionCreateManualRequestV1): Promise<TaskSessionDetailViewV1>;
  delete(request: TaskSessionDeleteRequestV1): Promise<TaskSessionDeleteResultV1>;
  generate(request: TaskSessionGenerateRequestV1): Promise<TaskSessionDetailViewV1>;
  get(request: TaskSessionGetRequestV1): Promise<TaskSessionDetailViewV1>;
  list(request: TaskSessionListRequestV1): Promise<TaskSessionPageViewV1>;
  reject(request: TaskSessionRejectRequestV1): Promise<TaskSessionDetailViewV1>;
  send(request: TaskSessionSendRequestV1): Promise<TaskSessionDetailViewV1>;
  subscribe(
    taskSessionId: TaskSessionId,
    listener: (event: TaskSessionSubscriptionEventV1) => void,
  ): () => void;
  update(request: TaskSessionUpdateRequestV1): Promise<TaskSessionDetailViewV1>;
}

export class TaskSessionApiError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, retryable: boolean) {
    super("Task session request failed");
    this.code = code;
    this.name = "TaskSessionApiError";
    this.retryable = retryable;
  }
}

export function createTaskSessionApi(port: IpcRendererPort): TaskSessionApi {
  const invoke = async (
    channel: TaskSessionIpcChannel,
    request: unknown,
  ): Promise<unknown> => {
    const parsedRequest = ipcContract[channel].request.safeParse(request);
    if (!parsedRequest.success) throw new TaskSessionApiError("invalid_request", false);
    let rawResponse: unknown;
    try {
      rawResponse = await port.invoke(channel, parsedRequest.data);
    } catch {
      throw new TaskSessionApiError("unavailable", true);
    }
    const parsedResponse = ipcContract[channel].response.safeParse(rawResponse);
    if (!parsedResponse.success) {
      throw new TaskSessionApiError("invalid_response", false);
    }
    if (!parsedResponse.data.ok) {
      throw new TaskSessionApiError(
        parsedResponse.data.error.code,
        parsedResponse.data.error.retryable,
      );
    }
    return parsedResponse.data.value;
  };

  const detail = <Request>(channel: TaskSessionIpcChannel) =>
    (request: Request) => invoke(channel, request) as Promise<TaskSessionDetailViewV1>;

  return Object.freeze({
    approve: detail<TaskSessionApproveRequestV1>(taskSessionIpcChannels.approve),
    cancel: detail<TaskSessionCancelRequestV1>(taskSessionIpcChannels.cancel),
    createAgent: detail<TaskSessionCreateAgentRequestV1>(taskSessionIpcChannels.createAgent),
    createManual: detail<TaskSessionCreateManualRequestV1>(taskSessionIpcChannels.createManual),
    delete: (request: TaskSessionDeleteRequestV1) =>
      invoke(taskSessionIpcChannels.delete, request) as Promise<TaskSessionDeleteResultV1>,
    generate: detail<TaskSessionGenerateRequestV1>(taskSessionIpcChannels.generate),
    get: detail<TaskSessionGetRequestV1>(taskSessionIpcChannels.get),
    list: (request: TaskSessionListRequestV1) =>
      invoke(taskSessionIpcChannels.list, request) as Promise<TaskSessionPageViewV1>,
    reject: detail<TaskSessionRejectRequestV1>(taskSessionIpcChannels.reject),
    send: detail<TaskSessionSendRequestV1>(taskSessionIpcChannels.send),
    subscribe: (
      taskSessionId: TaskSessionId,
      listener: (event: TaskSessionSubscriptionEventV1) => void,
    ) => {
      if (typeof listener !== "function") {
        throw new TaskSessionApiError("invalid_request", false);
      }
      const request = ipcContract[taskSessionIpcChannels.subscribe].request.safeParse({
        schema_version: 1,
        task_session_id: taskSessionId,
      });
      if (!request.success) throw new TaskSessionApiError("invalid_request", false);
      let active = true;
      let dispose: () => void;
      try {
        dispose = port.subscribe(taskSessionIpcChannels.subscribe, (value) => {
          if (!active) return;
          const event = taskSessionSubscriptionEventSchema.safeParse(value);
          if (!event.success || event.data.task_session_id !== taskSessionId) return;
          try {
            Promise.resolve(listener(event.data)).catch(() => undefined);
          } catch {
            // Renderer listeners cannot break the closed bridge.
          }
        });
      } catch {
        throw new TaskSessionApiError("unavailable", true);
      }
      void invoke(taskSessionIpcChannels.subscribe, request.data).catch(() => {
        if (active) {
          active = false;
          safeDispose(dispose);
        }
      });
      return () => {
        if (!active) return;
        active = false;
        safeDispose(dispose);
      };
    },
    update: detail<TaskSessionUpdateRequestV1>(taskSessionIpcChannels.update),
  });
}

function safeDispose(dispose: () => void): void {
  try {
    dispose();
  } catch {
    // Teardown remains idempotent.
  }
}

import {
  ipcChannels,
  ipcContract,
  taskSessionIpcChannels,
  taskSessionActivityEventSchema,
  taskSessionSubscriptionEventSchema,
  type TaskSessionActivityEventV1,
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
  creationBudgetExpand(request: TaskSessionCreationBudgetExpandRequestV1): Promise<TaskSessionDetailViewV1>;
  creationNewIntent(request: TaskSessionCreationNewIntentRequestV1): Promise<TaskSessionDetailViewV1>;

  creationPolicy(request: TaskSessionCreationPolicyRequestV1): Promise<TaskSessionDetailViewV1>;
  creationContinue(request: TaskSessionCreationContinueRequestV1): Promise<TaskSessionDetailViewV1>;
  creationEdit(request: TaskSessionCreationEditRequestV1): Promise<TaskSessionDetailViewV1>;
  creationUndo(request: TaskSessionCreationUndoRequestV1): Promise<TaskSessionDetailViewV1>;
  creationRedo(request: TaskSessionCreationRedoRequestV1): Promise<TaskSessionDetailViewV1>;
  creationAssessment(request:TaskSessionCreationAssessmentRequestV1):Promise<TaskSessionDetailViewV1>;
  creationSeriesAdoption(request: TaskSessionCreationSeriesAdoptionRequestV1): Promise<TaskSessionDetailViewV1>;
  creationConfirmReview(request: TaskSessionCreationConfirmReviewRequestV1): Promise<TaskSessionDetailViewV1>;

  approve(request: TaskSessionApproveRequestV1): Promise<TaskSessionDetailViewV1>;
  cancel(request: TaskSessionCancelRequestV1): Promise<TaskSessionDetailViewV1>;
  createAgent(request: TaskSessionCreateAgentRequestV1): Promise<TaskSessionDetailViewV1>;
  createManual(request: TaskSessionCreateManualRequestV1): Promise<TaskSessionDetailViewV1>;
  delete(request: TaskSessionDeleteRequestV1): Promise<TaskSessionDeleteResultV1>;
  generate(request: TaskSessionGenerateRequestV1): Promise<TaskSessionDetailViewV1>;
  get(request: TaskSessionGetRequestV1): Promise<TaskSessionDetailViewV1>;
  list(request: TaskSessionListRequestV1): Promise<TaskSessionPageViewV1>;
  onActivity?(listener: (event: TaskSessionActivityEventV1) => void): () => void;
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

// Electron drops custom Error properties across contextBridge promise rejections.
// Keep the public retry contract as cloneable scalars, without private IPC details.
function bridgeFailure(code: string, retryable: boolean): Readonly<Pick<TaskSessionApiError, "name" | "message" | "code" | "retryable">> {
  return Object.freeze({ name: "TaskSessionApiError", message: "Task session request failed", code, retryable });
}

export function createTaskSessionApi(port: IpcRendererPort): TaskSessionApi {
  const invoke = async (
    channel: TaskSessionIpcChannel,
    request: unknown,
  ): Promise<unknown> => {
    const parsedRequest = ipcContract[channel].request.safeParse(request);
    if (!parsedRequest.success) throw bridgeFailure("invalid_request", false);
    let reply: unknown;
    try {
      reply = await port.invoke(channel, parsedRequest.data);
    } catch {
      throw bridgeFailure("unavailable", true);
    }
    const parsedResponse = ipcContract[channel].response.safeParse(reply);
    if (!parsedResponse.success) {
      throw bridgeFailure("invalid_response", false);
    }
    if (!parsedResponse.data.ok) {
      throw bridgeFailure(
        parsedResponse.data.error.code,
        parsedResponse.data.error.retryable,
      );
    }
    return parsedResponse.data.value;
  };

  const detail = <Request>(channel: TaskSessionIpcChannel) =>
    (request: Request) => invoke(channel, request) as Promise<TaskSessionDetailViewV1>;

  return Object.freeze({
    creationBudgetExpand: detail<TaskSessionCreationBudgetExpandRequestV1>(taskSessionIpcChannels.creationBudgetExpand),
    creationNewIntent: detail<TaskSessionCreationNewIntentRequestV1>(taskSessionIpcChannels.creationNewIntent),

    creationPolicy: detail<TaskSessionCreationPolicyRequestV1>(taskSessionIpcChannels.creationPolicy),
    creationContinue: detail<TaskSessionCreationContinueRequestV1>(taskSessionIpcChannels.creationContinue),
    creationEdit: detail<TaskSessionCreationEditRequestV1>(taskSessionIpcChannels.creationEdit),
    creationUndo: detail<TaskSessionCreationUndoRequestV1>(taskSessionIpcChannels.creationUndo),
    creationRedo: detail<TaskSessionCreationRedoRequestV1>(taskSessionIpcChannels.creationRedo),
    creationAssessment:detail<TaskSessionCreationAssessmentRequestV1>(taskSessionIpcChannels.creationAssessment),
    creationSeriesAdoption: detail<TaskSessionCreationSeriesAdoptionRequestV1>(taskSessionIpcChannels.creationSeriesAdoption),
    creationConfirmReview: detail<TaskSessionCreationConfirmReviewRequestV1>(taskSessionIpcChannels.creationConfirmReview),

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
    onActivity: (listener: (event: TaskSessionActivityEventV1) => void) => {
      if (typeof listener !== "function") throw new TaskSessionApiError("invalid_request", false);
      let active = true;
      const dispose = port.subscribe(ipcChannels.taskSessionActivity, value => {
        if (!active) return;
        const event = taskSessionActivityEventSchema.safeParse(value);
        if (!event.success) return;
        try {
          Promise.resolve(listener(event.data)).catch(() => undefined);
        } catch {
          // Renderer listeners cannot interrupt the bridge.
        }
      });
      return () => {
        if (!active) return;
        active = false;
        safeDispose(dispose);
      };
    },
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

import {
  ipcChannels,
  taskSessionDetailViewSchema,
  taskSessionIpcChannels,
  taskSessionSubscriptionEventSchema,
  type IpcChannel,
} from "@onepix/contracts";
import { describe, expect, it } from "vitest";

import {
  createTaskSessionApi,
  TaskSessionApiError,
} from "../../src/preload/task-session-api.js";
import type {
  IpcEventChannel,
  IpcRendererPort,
} from "../../src/preload/ipc-renderer-port.js";

const taskSessionId = `task_session_${"a".repeat(26)}`;
const detail = taskSessionDetailViewSchema.parse({
  agent_attempt_ids: [],
  conversation: [],
  created_at: "2026-09-02T00:00:00.000Z",
  display_title: "兔子短片",
  kind: "agent",
  output_policy: "global",
  phase: "conversing",
  revision: 0,
  runs: [],
  schema_version: 1,
  task_session_id: taskSessionId,
  updated_at: "2026-09-02T00:00:00.000Z",
});

class FakePort implements IpcRendererPort {
  readonly invocations: Array<{ readonly channel: IpcChannel; readonly request: unknown }> = [];
  readonly listeners = new Map<IpcEventChannel, (value: unknown) => void>();
  nextResponse: unknown = { ok: true, value: detail };

  async invoke(channel: IpcChannel, request: unknown): Promise<unknown> {
    this.invocations.push({ channel, request });
    return this.nextResponse;
  }

  subscribe(channel: IpcEventChannel, listener: (value: unknown) => void): () => void {
    this.listeners.set(channel, listener);
    return () => this.listeners.delete(channel);
  }
}

describe("closed task session Preload API", () => {
  it("carries only validated history projections and never accepts caller-supplied text as a reference", async () => {
    const port = new FakePort();
    const api = createTaskSessionApi(port);
    const request = { schema_version: 1 as const, task_session_id: taskSessionId };
    const history = { mode: "outline" as const, page_size: 1 };
    const cursor = { task_session_id: taskSessionId, sequence: 42 };
    const reference = { ...cursor, sha256: "a".repeat(64) };
    const hit = { ...reference, role: "user", excerpt: "窗台", display_title: "第一集", archived: false, turn: 5 };
    const value = { ...detail, history: { items: [hit], next_cursor: cursor } };
    port.nextResponse = { ok: true, value };
    await expect(api.get({ ...request, history })).resolves.toEqual(value);
    expect(port.invocations).toEqual([{ channel: taskSessionIpcChannels.get, request: { ...request, history } }]);
    const message = { ...request, expected_revision: 2, idempotency_key: "task_session_operation_" + "b".repeat(26), message: "继续" };
    port.nextResponse = { ok: true, value: detail };
    await expect(api.send({ ...message, history_references: [reference] })).resolves.toEqual(detail);
    await expect(api.send({ ...message, history_references: [hit] })).rejects.toMatchObject({ code: "invalid_request" });
    port.nextResponse = { ok: true, value: { ...detail, history: { items: [{ ...hit, tool_input: "private" }] } } };
    await expect(api.get({ ...request, history })).rejects.toMatchObject({ code: "invalid_response" });
    const conversation = (credit:unknown) => ({...detail, conversation:[{...request,sequence:0,
      event_id:"task_session_event_"+"a".repeat(26),timestamp:detail.created_at,
      payload:{type:"user.message",message:"继续",history_quotes:[credit]}}]});
    const {excerpt:_excerpt,...credit}=hit;
    port.nextResponse={ok:true,value:conversation(credit)};
    await expect(api.get(request)).resolves.toEqual(conversation(credit));
    port.nextResponse={ok:true,value:conversation(hit)};
    await expect(api.get(request)).rejects.toMatchObject({code:"invalid_response"});
  });
  it("preserves safe async error fields across the isolated-world clone boundary", async () => {
    const api = createTaskSessionApi(new FakePort());
    const failure = await api.get({ schema_version: 1, task_session_id: "invalid" } as never)
      .then(() => undefined, (error: unknown) => structuredClone(error));
    expect(failure).toEqual({ name: "TaskSessionApiError", message: "Task session request failed", code: "invalid_request", retryable: false });
  });

  it("transports a retryable availability failure without the private IPC exception", async () => {
    const port = new FakePort();
    port.invoke = async () => { throw Error("private upstream body and credentials"); };
    const failure = await createTaskSessionApi(port).get({ schema_version: 1, task_session_id: taskSessionId })
      .then(() => undefined, (error: unknown) => structuredClone(error));
    expect(failure).toEqual({ name: "TaskSessionApiError", message: "Task session request failed", code: "unavailable", retryable: true });
    expect(JSON.stringify(failure)).not.toContain("private");
  });

  it("validates requests and responses for named task operations", async () => {
    const port = new FakePort();
    const api = createTaskSessionApi(port);
    await expect(api.get({ schema_version: 1, task_session_id: taskSessionId }))
      .resolves.toEqual(detail);
    expect(port.invocations.at(-1)?.channel).toBe(taskSessionIpcChannels.get);

    await expect(api.send({
      expected_revision: 0,
      idempotency_key: `task_session_operation_${"b".repeat(26)}`,
      message: "继续",
      path: "/tmp/secret",
      schema_version: 1,
      task_session_id: taskSessionId,
    } as never)).rejects.toMatchObject({ code: "invalid_request" });

    port.nextResponse = { ok: true, value: { ...detail, api_key: "secret" } };
    await expect(api.get({ schema_version: 1, task_session_id: taskSessionId }))
      .rejects.toMatchObject({ code: "invalid_response" } satisfies Partial<TaskSessionApiError>);
  });

  it("drops malformed or cross-task subscription events", () => {
    const port = new FakePort();
    const api = createTaskSessionApi(port);
    const received: unknown[] = [];
    const dispose = api.subscribe(taskSessionId, (event) => received.push(event));
    const listener = port.listeners.get(taskSessionIpcChannels.subscribe)!;
    listener({ api_key: "secret" });
    listener(taskSessionSubscriptionEventSchema.parse({
      detail,
      schema_version: 1,
      sequence: 1,
      task_session_id: taskSessionId,
      timestamp: "2026-09-02T00:00:01.000Z",
    }));
    listener(taskSessionSubscriptionEventSchema.parse({
      detail: { ...detail, task_session_id: `task_session_${"c".repeat(26)}` },
      schema_version: 1,
      sequence: 2,
      task_session_id: `task_session_${"c".repeat(26)}`,
      timestamp: "2026-09-02T00:00:02.000Z",
    }));

    expect(received).toHaveLength(1);
    dispose();
    expect(port.listeners.has(taskSessionIpcChannels.subscribe)).toBe(false);
  });

  it("forwards a validated transient reply delta for its owning task", () => {
    const port = new FakePort();
    const api = createTaskSessionApi(port);
    const received: unknown[] = [];
    api.subscribe(taskSessionId, (event) => received.push(event));
    const listener = port.listeners.get(taskSessionIpcChannels.subscribe)!;
    listener({
      delta_sequence: 0,
      operation_id: `task_session_operation_${"b".repeat(26)}`,
      schema_version: 1,
      sequence: 1,
      task_session_id: taskSessionId,
      text: "正在生成",
      timestamp: "2026-09-02T00:00:01.000Z",
      turn_sequence: 0,
      type: "reply.delta",
    });

    expect(received).toEqual([expect.objectContaining({
      text: "正在生成",
      type: "reply.delta",
    })]);
  });

  it("observes background activity without replacing the open task subscription or exposing details", () => {
    const port = new FakePort();
    const api = createTaskSessionApi(port);
    const received: unknown[] = [];
    api.subscribe(taskSessionId, () => undefined);
    const backgroundId = `task_session_${"c".repeat(26)}`;
    const activity = {schema_version: 1, task_session_id: backgroundId, kind: "agent", phase: "idle", revision: 3,
      timestamp: "2026-09-02T00:00:02.000Z", updated_at: "2026-09-02T00:00:01.000Z",
      latest_run: {task_id: "task_background_run", status: "failed"}, abnormal: true};
    const dispose = api.onActivity!(event => received.push(event));
    const listener = port.listeners.get(ipcChannels.taskSessionActivity)!;
    listener({...activity, detail});
    listener({...activity, latest_run: {...activity.latest_run, paths: ["/private/result"]}});
    listener(activity);
    expect(received).toEqual([activity]);
    expect(port.invocations.map(call => call.channel)).toEqual([taskSessionIpcChannels.subscribe]);
    dispose();
    listener(activity);
    expect(received).toEqual([activity]);
    expect(port.listeners.has(taskSessionIpcChannels.subscribe)).toBe(true);
  });
});


it("forwards exact creation review identity through the closed bridge", async () => {
  const port = new FakePort();
  const api = createTaskSessionApi(port);
  const request = { schema_version: 1 as const, task_session_id: taskSessionId,
    operation_id: `task_session_operation_${"r".repeat(26)}`, expected_revision: 9,
    document_revision: 3, review_id: "review_script_3", stage: "script" as const };
  await expect(api.creationConfirmReview(request)).resolves.toEqual(detail);
  expect(port.invocations.at(-1)).toEqual({channel: "task-session:creation-confirm-review", request});
  await expect(api.creationConfirmReview({...request, local_path: "/tmp/private"} as never))
    .rejects.toMatchObject({code: "invalid_request"});
});

it("submits an exact episode result and confirms a proposal from the parent through the closed bridge", async () => {
  const port = new FakePort();
  const api = createTaskSessionApi(port);
  const base = {
    schema_version: 1 as const, task_session_id: taskSessionId,
    operation_id: `task_session_operation_${"s".repeat(26)}` as const,
    expected_revision: 5, document_revision: 2,
  };
  const request = { ...base, action: "request" as const, candidate_task_id: "task_episode_output", subject_digest: "a".repeat(64) };
  await expect(api.creationSeriesAdoption(request)).resolves.toEqual(detail);
  const confirmation = { ...base, action: "confirm" as const, proposal_id: "series_adoption_candidate" };
  await expect(api.creationSeriesAdoption(confirmation)).resolves.toEqual(detail);
  expect(port.invocations).toEqual([request, confirmation].map(request => ({ channel: "task-session:creation-series-adoption", request })));
  await expect(api.creationSeriesAdoption({ ...confirmation, candidate_task_id: request.candidate_task_id } as never))
    .rejects.toMatchObject({ code: "invalid_request" });
  expect(port.invocations).toHaveLength(2);
});

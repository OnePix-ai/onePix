import {
  taskSessionDetailViewSchema,
  taskSessionIpcChannels,
  type TaskSessionGetRequestV1,
} from "@onepix/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  TaskSessionIpcHandlers,
  type TaskSessionIpcClient,
} from "../../src/main/task-session-ipc-handlers.js";
import { TaskSessionUtilityClientError } from "../../src/main/task-session-utility-client.js";
import type {
  IpcSender,
  SenderLifecycleAdapter,
} from "../../src/main/ipc-handlers.js";
import type {
  CurrentFrameResolver,
  ResolvedFrame,
} from "../../src/main/sender-policy.js";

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

class Frame implements ResolvedFrame {
  detached = false;
  frameToken = "task-session-frame";
  origin = "onepix://app";
  parent: ResolvedFrame | null = null;
  processId = 2;
  routingId = 3;
  top: ResolvedFrame | null = this;
  url = "onepix://app/index.html";
  isDestroyed(): boolean { return false; }
}

function harness(onTitleSaved = vi.fn()) {
  const frame = new Frame();
  const rawFrame = Object.freeze({ frame: "task-session" });
  const sender: IpcSender = { send: vi.fn() };
  const client = {
    get: vi.fn(async (_request: TaskSessionGetRequestV1) => detail),
    subscribe: vi.fn(() => () => undefined),
    update: vi.fn(async () => ({ ...detail, display_title: "更新后的任务名", revision: 1 })),
  } as unknown as TaskSessionIpcClient;
  const lifecycle: SenderLifecycleAdapter = {
    isDestroyed: () => false,
    onDestroyed: () => () => undefined,
    onNavigated: () => () => undefined,
  };
  const frameResolver: CurrentFrameResolver = {
    resolveCurrent: (candidate) => candidate === rawFrame ? frame : undefined,
  };
  const handlers = new TaskSessionIpcHandlers({
    appOrigin: "onepix://app",
    client,
    frameResolver,
    onTitleSaved,
    senderLifecycle: lifecycle,
  });
  handlers.activate();
  return { client, frame, handlers, rawFrame, sender };
}

describe("task session Main IPC handlers", () => {
  const subscribeRequest = { schema_version: 1, task_session_id: taskSessionId } as const;

  it("passes a validated history lookup only to the task service, without opening a subscription", async () => {
    const { client, handlers, rawFrame, sender } = harness();
    const route = handlers.routes.get(taskSessionIpcChannels.get)!;
    const input = { ...subscribeRequest, history: { mode: "search", scope: "project", query: "窗台", include_archived: true } };
    const page = { ...detail, history: { items: [] } };
    vi.mocked(client.get).mockResolvedValueOnce(page);
    await expect(route({ sender, senderFrame: rawFrame }, input)).resolves.toEqual({ ok: true, value: page });
    expect(client.get).toHaveBeenCalledExactlyOnceWith(input, expect.any(AbortSignal));
    expect(client.subscribe).not.toHaveBeenCalled();
    handlers.dispose();
  });

  it.each(["conflict", "storage_error", "unavailable"] as const)(
    "keeps a single live subscription during an initial %s snapshot failure",
    async code => {
      const { client, handlers, rawFrame, sender } = harness();
      const route = handlers.routes.get(taskSessionIpcChannels.subscribe)!;
      vi.mocked(client.get).mockRejectedValueOnce(new TaskSessionUtilityClientError(code, true));
      const pending = route({ sender, senderFrame: rawFrame }, subscribeRequest);
      const event = { ...subscribeRequest, sequence: 1, timestamp: detail.updated_at, detail };
      vi.mocked(client.subscribe).mock.calls[0]![1](event);
      await expect(pending).resolves.toEqual({ ok: true, value: detail });
      expect(client.get).toHaveBeenCalledTimes(2);
      expect(client.subscribe).toHaveBeenCalledOnce();
      expect(sender.send).toHaveBeenCalledWith(taskSessionIpcChannels.subscribe, event);
      handlers.dispose();
      vi.mocked(client.subscribe).mock.calls[0]![1](event);
      expect(sender.send).toHaveBeenCalledOnce();
    },
  );

  it.each(["denied", "cancelled", "not_found", "untrusted_sender", "conflict"] as const)(
    "closes the subscription without retrying a %s snapshot",
    async code => {
      const { client, handlers, rawFrame, sender } = harness();
      const route = handlers.routes.get(taskSessionIpcChannels.subscribe)!;
      vi.mocked(client.get).mockRejectedValueOnce(new TaskSessionUtilityClientError(code, code === "cancelled"));
      await expect(route({ sender, senderFrame: rawFrame }, subscribeRequest))
        .resolves.toMatchObject({ ok: false, error: { code } });
      expect(client.get).toHaveBeenCalledOnce();
      expect(handlers.activeSubscriptions()).toBe(0);
    },
  );

  it("stops after one retry and reports a persistent snapshot failure", async () => {
    const { client, handlers, rawFrame, sender } = harness();
    vi.mocked(client.get).mockRejectedValue(new TaskSessionUtilityClientError("unavailable", true));
    const route = handlers.routes.get(taskSessionIpcChannels.subscribe)!;
    await expect(route({ sender, senderFrame: rawFrame }, subscribeRequest))
      .resolves.toEqual({ ok: false, error: { code: "unavailable", retryable: true } });
    expect(client.get).toHaveBeenCalledTimes(2);
    expect(handlers.activeSubscriptions()).toBe(0);
  });

  it("never retries or clears a replacement subscription on a late snapshot failure", async () => {
    const { client, handlers, rawFrame, sender } = harness();
    const route = handlers.routes.get(taskSessionIpcChannels.subscribe)!;
    const request = { sender, senderFrame: rawFrame };
    const first = Promise.withResolvers<typeof detail>();
    vi.mocked(client.get).mockReturnValueOnce(first.promise);
    const pending = route(request, subscribeRequest);
    await expect(route(request, subscribeRequest)).resolves.toEqual({ ok: true, value: detail });
    first.reject(new TaskSessionUtilityClientError("conflict", true));
    await expect(pending).resolves.toMatchObject({ ok: false });
    expect(client.get).toHaveBeenCalledTimes(2);
    expect(handlers.activeSubscriptions()).toBe(1);
  });

  it("validates trusted senders and dispatches a task-scoped request", async () => {
    const { client, handlers, rawFrame, sender } = harness();
    const route = handlers.routes.get(taskSessionIpcChannels.get)!;
    await expect(route({ sender, senderFrame: rawFrame }, {
      schema_version: 1,
      task_session_id: taskSessionId,
    })).resolves.toEqual({ ok: true, value: detail });
    expect(client.get).toHaveBeenCalledOnce();

    const untrusted = new Frame();
    untrusted.origin = "https://attacker.invalid";
    await expect(route({ sender, senderFrame: untrusted }, {
      schema_version: 1,
      task_session_id: taskSessionId,
    })).resolves.toMatchObject({
      error: { code: "untrusted_sender" },
      ok: false,
    });
  });

  it("invalidates file labels only after a task title update succeeds", async () => {
    const onTitleSaved = vi.fn();
    const { client, handlers, rawFrame, sender } = harness(onTitleSaved);
    const route = handlers.routes.get(taskSessionIpcChannels.update)!;
    const request = {
      schema_version: 1, task_session_id: taskSessionId, expected_revision: 0,
      idempotency_key: `task_session_operation_${"a".repeat(26)}`,
    };
    await expect(route({ sender, senderFrame: rawFrame }, { ...request, run_task_id: "task_rabbit" }))
      .resolves.toMatchObject({ ok: true });
    expect(onTitleSaved).not.toHaveBeenCalled();
    vi.mocked(client.update).mockRejectedValueOnce(new Error("conflict"));
    await expect(route({ sender, senderFrame: rawFrame }, { ...request, display_title: "更新后的任务名" }))
      .resolves.toMatchObject({ ok: false });
    expect(onTitleSaved).not.toHaveBeenCalled();
    await expect(route({ sender, senderFrame: rawFrame }, { ...request, display_title: "更新后的任务名" }))
      .resolves.toMatchObject({ ok: true });
    expect(onTitleSaved).toHaveBeenCalledOnce();
    expect(onTitleSaved).toHaveBeenCalledWith(expect.objectContaining({
      task_session_id: taskSessionId, display_title: "更新后的任务名",
    }));
  });
});

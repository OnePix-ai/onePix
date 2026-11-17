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

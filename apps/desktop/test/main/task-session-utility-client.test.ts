import {
  taskSessionDetailViewSchema,
  taskSessionSubscriptionEventSchema,
  utilityEventSchema,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";
import { describe, expect, it } from "vitest";

import { TaskSessionUtilityClient } from "../../src/main/task-session-utility-client.js";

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

class FakeSupervisor {
  readonly commands: UtilityCommand[] = [];
  readonly disposed = new Set<() => void>();
  readonly events = new Set<(event: UtilityEvent) => void>();
  readonly ready = new Set<() => void>();
  request(command: UtilityCommand): void { this.commands.push(command); }
  subscribe(listener: (event: UtilityEvent) => void): () => void {
    this.events.add(listener);
    return () => this.events.delete(listener);
  }
  onGenerationDisposed(listener: () => void): () => void {
    this.disposed.add(listener);
    return () => this.disposed.delete(listener);
  }
  onGenerationReady(listener: () => void): () => void {
    this.ready.add(listener);
    return () => this.ready.delete(listener);
  }
  generationReady(): void { for (const listener of this.ready) listener(); }
  generationDisposed(): void { for (const listener of this.disposed) listener(); }
  emit(event: UtilityEvent): void { for (const listener of this.events) listener(event); }
}

describe("TaskSessionUtilityClient", () => {
  it("correlates a strict detail response and forwards task-scoped events", async () => {
    const supervisor = new FakeSupervisor();
    let requestNumber = 0;
    const client = new TaskSessionUtilityClient({
      clock: { now: () => new Date("2026-09-02T00:00:00.000Z") },
      nextRequestId: () => `task_session_request_${String(++requestNumber).padStart(4, "0")}`,
      requestTimeoutMs: 1_000,
      supervisor,
      timer: { clearTimeout() {}, setTimeout() { return 1; } },
    });
    supervisor.generationReady();
    const received: unknown[] = [];
    client.subscribe(taskSessionId, (event) => received.push(event));

    expect(client.hasPendingRequests()).toBe(false);
    const pending = client.get({ schema_version: 1, task_session_id: taskSessionId });
    expect(client.hasPendingRequests()).toBe(true);
    const command = supervisor.commands.at(-1)!;
    expect(command).toMatchObject({
      request: { task_session_id: taskSessionId },
      type: "task-session.get",
    });
    supervisor.emit(utilityEventSchema.parse({
      detail,
      request_id: command.request_id,
      schema_version: 1,
      timestamp: "2026-09-02T00:00:00.000Z",
      type: "task-session.detail",
    }));
    await expect(pending).resolves.toEqual(detail);
    expect(client.hasPendingRequests()).toBe(false);

    const history = { mode: "outline" as const, page_size: 1 };
    const lookup = client.get({ schema_version: 1, task_session_id: taskSessionId, history });
    const query = supervisor.commands.at(-1)!;
    expect(query).toMatchObject({ type: "task-session.get", request: { history } });
    const page = { ...detail, history: { items: [{ task_session_id: taskSessionId, sequence: 1,
      sha256: "b".repeat(64), role: "user", turn: 1, archived: false, excerpt: "第一幕", display_title: "兔子短片" }] } };
    supervisor.emit(utilityEventSchema.parse({
      detail: page, request_id: query.request_id, schema_version: 1,
      timestamp: "2026-09-02T00:00:00.000Z", type: "task-session.detail",
    }));
    await expect(lookup).resolves.toEqual(page);
    expect(received).toEqual([]);

    const event = taskSessionSubscriptionEventSchema.parse({
      detail,
      schema_version: 1,
      sequence: 1,
      task_session_id: taskSessionId,
      timestamp: "2026-09-02T00:00:01.000Z",
    });
    supervisor.emit(utilityEventSchema.parse({
      event,
      request_id: "task_session_subscription",
      schema_version: 1,
      timestamp: "2026-09-02T00:00:01.000Z",
      type: "task-session.changed",
    }));
    expect(received).toEqual([event]);
  });

  it("refreshes subscribed task sessions after Utility restart", async () => {
    const supervisor = new FakeSupervisor();
    let requestNumber = 0;
    const client = new TaskSessionUtilityClient({
      clock: { now: () => new Date("2026-09-02T00:00:02.000Z") },
      nextRequestId: () => `task_session_request_${String(++requestNumber).padStart(4, "0")}`,
      requestTimeoutMs: 1_000,
      supervisor,
      timer: { clearTimeout() {}, setTimeout() { return 1; } },
    });
    supervisor.generationReady();
    const received: unknown[] = [];
    client.subscribe(taskSessionId, (event) => received.push(event));

    supervisor.generationDisposed();
    supervisor.generationReady();
    const refresh = supervisor.commands.at(-1)!;
    expect(refresh).toMatchObject({
      request: { task_session_id: taskSessionId },
      type: "task-session.get",
    });
    supervisor.emit(utilityEventSchema.parse({
      detail: { ...detail, phase: "idle", revision: 1 },
      request_id: refresh.request_id,
      schema_version: 1,
      timestamp: "2026-09-02T00:00:02.000Z",
      type: "task-session.detail",
    }));

    await expect.poll(() => received.length).toBe(1);
    expect(received).toEqual([
      expect.objectContaining({
        detail: expect.objectContaining({ phase: "idle", revision: 1 }),
        task_session_id: taskSessionId,
      }),
    ]);

    const firstChangedEvent = taskSessionSubscriptionEventSchema.parse({
      detail: { ...detail, phase: "idle", revision: 2 },
      schema_version: 1,
      sequence: 1,
      task_session_id: taskSessionId,
      timestamp: "2026-09-02T00:00:03.000Z",
    });
    supervisor.emit(utilityEventSchema.parse({
      event: firstChangedEvent,
      request_id: "task_session_subscription_after_restart",
      schema_version: 1,
      timestamp: "2026-09-02T00:00:03.000Z",
      type: "task-session.changed",
    }));

    expect(received).toEqual([
      expect.objectContaining({
        detail: expect.objectContaining({ phase: "idle", revision: 1 }),
        task_session_id: taskSessionId,
      }),
      firstChangedEvent,
    ]);
  });

  it("forwards reply deltas once and drops duplicate or older subscription sequences", () => {
    const supervisor = new FakeSupervisor();
    const client = new TaskSessionUtilityClient({
      clock: { now: () => new Date("2026-09-02T00:00:00.000Z") },
      nextRequestId: () => "task_session_request_delta",
      requestTimeoutMs: 1_000,
      supervisor,
      timer: { clearTimeout() {}, setTimeout() { return 1; } },
    });
    supervisor.generationReady();
    const received: unknown[] = [];
    client.subscribe(taskSessionId, (event) => received.push(event));
    const delta = taskSessionSubscriptionEventSchema.parse({
      delta_sequence: 0,
      operation_id: `task_session_operation_${"e".repeat(26)}`,
      schema_version: 1,
      sequence: 2,
      task_session_id: taskSessionId,
      text: "正在生成",
      timestamp: "2026-09-02T00:00:01.000Z",
      turn_sequence: 0,
      type: "reply.delta",
    });
    for (const event of [delta, delta, { ...delta, sequence: 1 }]) {
      supervisor.emit(utilityEventSchema.parse({
        event,
        request_id: "task_session_subscription",
        schema_version: 1,
        timestamp: "2026-09-02T00:00:01.000Z",
        type: "task-session.changed",
      }));
    }

    expect(received).toEqual([delta]);
  });
});

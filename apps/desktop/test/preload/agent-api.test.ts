import {
  agentActivitySnapshotViewSchema,
  agentActivityRecordStatusEventSchema,
  agentActivityStatusEventSchema,
  agentCurrentSessionValueSchema,
  agentIpcChannels,
  agentPlanRequestIpcSchema,
  agentSessionViewSchema,
  agentStatusEventSchema,
  ipcContract,
  type IpcChannel,
} from "@onepix/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  AgentApiError,
  createAgentApi,
} from "../../src/preload/agent-api.js";
import { createOnePixApi } from "../../src/preload/api.js";
import type {
  IpcEventChannel,
  IpcRendererPort,
} from "../../src/preload/ipc-renderer-port.js";

const NOW = "2026-08-05T09:00:00.000Z";
const SESSION_ID = `agt_${"6".repeat(32)}`;
const OWNER_TOKEN = `agt_owner_${"7".repeat(64)}`;
const GOAL = agentPlanRequestIpcSchema.parse({
  request: {
  budget: {
    max_approval_points: 0,
    max_cost_microunits: 0,
    max_time_ms: 1_000,
    max_tool_calls: 1,
  },
  capability_requirements: [],
  constraints: {},
  context_scopes: [{ id: "local", kind: "user" }],
  desired_artifact_kinds: ["video"],
  goal: "Create one concise local video.",
  preferred_pipeline: { id: "standard", version: "1.0.0" },
  prompt_version: "1.0.0",
  schema_version: 1,
    skill_set_version: "1.0.0",
  },
  workspace: { display_title: "新任务", output_policy: "global" },
});
const SESSION = agentSessionViewSchema.parse({
  agent_session_id: SESSION_ID,
  created_at: NOW,
  owner_token: OWNER_TOKEN,
  revision: 2,
  schema_version: 1,
  status: "planning",
  updated_at: NOW,
});
const CURRENT = agentCurrentSessionValueSchema.parse({
  availability: { available: false, reason: "provider_unavailable" },
  session: SESSION,
});
const STATUS = agentStatusEventSchema.parse({
  schema_version: 1,
  sequence: 0,
  session: SESSION,
  timestamp: NOW,
});
const ACTIVITY = agentActivityStatusEventSchema.parse({
  event: {
    activity_id: `${SESSION_ID}.plan_generation`,
    agent_session_id: SESSION_ID,
    kind: "plan_generation",
    schema_version: 1,
    sequence: 1,
    status: "running",
    timestamp: NOW,
  },
  schema_version: 1,
});
const ACTIVITY_VIEW = agentActivitySnapshotViewSchema.parse({
  record_status: "available",
  snapshot: {
    activities: [ACTIVITY.event],
    agent_session_id: SESSION_ID,
    last_sequence: 1,
    schema_version: 1,
  },
});
const ACTIVITY_UNAVAILABLE = agentActivityRecordStatusEventSchema.parse({
  activity: {
    agent_session_id: SESSION_ID,
    record_status: "unavailable",
  },
  schema_version: 1,
});

class FakePort implements IpcRendererPort {
  readonly currentValues: unknown[] = [];
  readonly invocations: Array<{ channel: IpcChannel; request: unknown }> = [];
  readonly listeners = new Map<IpcEventChannel, Set<(value: unknown) => void>>();
  readonly teardown = new Set<() => void>();
  nextResponse: unknown;

  async invoke(channel: IpcChannel, request: unknown): Promise<unknown> {
    this.invocations.push({ channel, request });
    if (this.nextResponse !== undefined) return this.nextResponse;
    switch (channel) {
      case agentIpcChannels.activityForTask:
        return { ok: true, value: ACTIVITY_VIEW };
      case agentIpcChannels.plan:
      case agentIpcChannels.cancel:
      case agentIpcChannels.approveAndStart:
      case agentIpcChannels.reject:
        return { ok: true, value: SESSION };
      case agentIpcChannels.sessionCurrent:
        return { ok: true, value: this.currentValues.shift() ?? CURRENT };
      case agentIpcChannels.subscribe:
        return { ok: true, value: SESSION };
      case agentIpcChannels.documentImport:
        return {
          ok: true,
          value: {
            display_label: "notes.md",
            document_id: "agent-document",
            scope: { id: "local", kind: "user" },
            source_sha256: "a".repeat(64),
          },
        };
      case agentIpcChannels.documentRemove:
        return { ok: true, value: {} };
      default:
        throw new Error("Unexpected non-Agent IPC invocation");
    }
  }

  onTeardown(listener: () => void): () => void {
    this.teardown.add(listener);
    return () => this.teardown.delete(listener);
  }

  subscribe(channel: IpcEventChannel, listener: (value: unknown) => void): () => void {
    const listeners = this.listeners.get(channel) ?? new Set();
    listeners.add(listener);
    this.listeners.set(channel, listeners);
    return () => listeners.delete(listener);
  }

  emit(channel: IpcEventChannel, value: unknown): void {
    for (const listener of [...(this.listeners.get(channel) ?? [])]) listener(value);
  }
}

describe("closed Agent Preload API", () => {
  it("exposes exactly nine schema-checked Agent capabilities", async () => {
    const port = new FakePort();
    const api = createAgentApi(port);

    expect(Object.keys(api).sort()).toEqual([
      "activityForTask",
      "approveAndStart",
      "cancel",
      "current",
      "importDocument",
      "plan",
      "reject",
      "removeDocument",
      "subscribe",
    ]);
    await expect(api.activityForTask("task_agent_started")).resolves.toEqual(ACTIVITY_VIEW);
    expect(port.invocations.at(-1)).toEqual({
      channel: agentIpcChannels.activityForTask,
      request: { task_id: "task_agent_started" },
    });
    await expect(api.activityForTask("../session.json")).rejects.toMatchObject({
      code: "invalid_request",
    });
    await expect(api.plan(GOAL)).resolves.toEqual(SESSION);
    expect(port.invocations.at(-1)).toEqual({ channel: agentIpcChannels.plan, request: GOAL });
    await expect(api.plan({
      ...GOAL,
      request: { ...GOAL.request, goal: "g".repeat(4_097) },
    })).resolves.toEqual(SESSION);
    expect(port.invocations.at(-1)?.request).toMatchObject({
      request: { goal: "g".repeat(4_097) },
    });
    await expect(api.plan({
      ...GOAL,
      request: { ...GOAL.request, goal: "g".repeat(256 * 1_024) },
    })).resolves.toEqual(SESSION);
    expect(port.invocations.at(-1)?.request).toMatchObject({
      request: { goal: "g".repeat(256 * 1_024) },
    });
    await expect(api.plan({
      ...GOAL,
      request: { ...GOAL.request, goal: "g".repeat((256 * 1_024) + 1) },
    })).rejects
      .toMatchObject({ code: "invalid_request" } satisfies Partial<AgentApiError>);
    expect(port.invocations).toHaveLength(4);

    port.nextResponse = {
      ok: true,
      value: { ...SESSION, api_key: "do-not-expose" },
    };
    await expect(api.plan(GOAL)).rejects
      .toMatchObject({ code: "invalid_response" } satisfies Partial<AgentApiError>);
    expect(JSON.stringify(await createAgentApi(new FakePort()).current())).not.toContain("api_key");
  });

  it("round-trips exact Renderer overrides but rejects resolved policy authority", async () => {
    const port = new FakePort();
    const api = createAgentApi(port);
    const exactSelection = {
      model_id: "text-model",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "reviewed-provider",
    } as const;
    const request = {
      ...GOAL,
      request: {
        ...GOAL.request,
        model_overrides: {
          execution: { text: exactSelection },
          planning: exactSelection,
          schema_version: 1 as const,
        },
      },
    };

    await expect(api.plan(request)).resolves.toEqual(SESSION);
    expect(port.invocations.at(-1)).toEqual({ channel: agentIpcChannels.plan, request });
    await expect(api.plan({
      ...request,
      request: {
        ...request.request,
        resolved_model_policy: {
          execution: {},
          planning: exactSelection,
          schema_version: 1,
        },
      },
    } as typeof request)).rejects.toMatchObject({ code: "invalid_request" });
    expect(port.invocations).toHaveLength(1);
  });

  it("multiplexes one native subscription and removes it on unsubscribe or teardown", async () => {
    const port = new FakePort();
    const api = createAgentApi(port);
    const first: unknown[] = [];
    const second: unknown[] = [];
    const unsubscribeFirst = api.subscribe((event) => first.push(event));
    const unsubscribeSecond = api.subscribe((event) => second.push(event));
    await Promise.resolve();
    await Promise.resolve();

    expect(port.listeners.get(agentIpcChannels.subscribe)?.size).toBe(1);
    await vi.waitFor(() => expect(port.invocations.map(({ channel }) => channel)).toEqual([
      agentIpcChannels.sessionCurrent,
      agentIpcChannels.subscribe,
      agentIpcChannels.sessionCurrent,
    ]));
    port.emit(agentIpcChannels.subscribe, STATUS);
    port.emit(agentIpcChannels.subscribe, ACTIVITY);
    port.emit(agentIpcChannels.subscribe, ACTIVITY_UNAVAILABLE);
    await vi.waitFor(() => {
      expect(first).toEqual([
        { current: CURRENT, schema_version: 1 },
        STATUS,
        ACTIVITY,
        ACTIVITY_UNAVAILABLE,
      ]);
      expect(second).toEqual([
        { current: CURRENT, schema_version: 1 },
        STATUS,
        ACTIVITY,
        ACTIVITY_UNAVAILABLE,
      ]);
    });

    unsubscribeFirst();
    expect(port.listeners.get(agentIpcChannels.subscribe)?.size).toBe(1);
    unsubscribeSecond();
    expect(port.listeners.get(agentIpcChannels.subscribe)?.size).toBe(0);

    api.subscribe(() => undefined);
    for (const teardown of [...port.teardown]) teardown();
    expect(port.listeners.get(agentIpcChannels.subscribe)?.size).toBe(0);
  });

  it("queues a live activity that arrives before the current snapshot binds", async () => {
    const port = new FakePort();
    const api = createAgentApi(port);
    const received: unknown[] = [];

    const unsubscribe = api.subscribe((event) => received.push(event));
    port.emit(agentIpcChannels.subscribe, ACTIVITY);
    await vi.waitFor(() => expect(received).toEqual([
      ACTIVITY,
      { current: CURRENT, schema_version: 1 },
    ]));

    unsubscribe();
  });

  it("reconciles the current snapshot after the Main subscription becomes active", async () => {
    const failed = agentSessionViewSchema.parse({
      ...SESSION,
      error: { code: "provider_error", retryable: true },
      revision: 3,
      status: "failed",
    });
    const failedCurrent = agentCurrentSessionValueSchema.parse({
      ...CURRENT,
      activity: ACTIVITY_VIEW,
      session: failed,
    });
    const port = new FakePort();
    port.currentValues.push(CURRENT, failedCurrent);
    const api = createAgentApi(port);
    const received: unknown[] = [];

    const unsubscribe = api.subscribe((event) => received.push(event));

    await vi.waitFor(() => expect(received).toContainEqual({
      current: failedCurrent,
      schema_version: 1,
    }));
    expect(port.invocations.map(({ channel }) => channel)).toEqual([
      agentIpcChannels.sessionCurrent,
      agentIpcChannels.subscribe,
      agentIpcChannels.sessionCurrent,
    ]);
    unsubscribe();
  });

  it("is composed into window.onePix without exposing generic transport", () => {
    const api = createOnePixApi(new FakePort());
    expect(Object.keys(api.agent).sort()).toEqual(Object.keys(createAgentApi(new FakePort())).sort());
    expect("invoke" in api.agent || "send" in api.agent || "tools" in api.agent).toBe(false);
    expect(ipcContract[agentIpcChannels.subscribe].event).toBeDefined();
  });
});

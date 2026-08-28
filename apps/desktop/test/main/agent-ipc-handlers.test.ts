import {
  agentActivitySnapshotViewSchema,
  agentActivityRecordStatusEventSchema,
  agentActivityStatusEventSchema,
  agentCurrentSessionValueSchema,
  agentIpcChannels,
  agentPlanRequestIpcSchema,
  agentSessionViewSchema,
  agentStatusEventSchema,
  utilityEventSchema,
  type AgentStatusEventV1,
  type AgentSubscriptionEventV1,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";
import { describe, expect, it } from "vitest";
import {
  defaultRenderStyleIntent,
  defaultRenderStyleSpec,
  renderStyleAgentCatalogSnapshotSchema,
} from "@onepix/domain";

import {
  AgentIpcHandlers,
  type AgentIpcClient,
} from "../../src/main/agent-ipc-handlers.js";
import {
  AgentUtilityClient,
  AgentUtilityClientError,
} from "../../src/main/agent-utility-client.js";
import type {
  IpcSender,
  SenderLifecycleAdapter,
} from "../../src/main/ipc-handlers.js";
import type {
  CurrentFrameResolver,
  ResolvedFrame,
} from "../../src/main/sender-policy.js";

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
const NEXT_SESSION = agentSessionViewSchema.parse({
  ...SESSION,
  agent_session_id: `agt_${"8".repeat(32)}`,
  owner_token: `agt_owner_${"9".repeat(64)}`,
});
const NEXT_STATUS = agentStatusEventSchema.parse({
  ...STATUS,
  session: NEXT_SESSION,
});
const ACTIVITY = agentActivityStatusEventSchema.parse({
  event: {
    activity_id: `${SESSION_ID}.plan_generation`,
    agent_session_id: SESSION_ID,
    detail: { request_count: 1 },
    kind: "plan_generation",
    schema_version: 1,
    sequence: 1,
    status: "completed",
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
const NEXT_ACTIVITY = agentActivityStatusEventSchema.parse({
  event: {
    ...ACTIVITY.event,
    activity_id: `${NEXT_SESSION.agent_session_id}.plan_generation`,
    agent_session_id: NEXT_SESSION.agent_session_id,
  },
  schema_version: 1,
});
const ACTIVITY_UNAVAILABLE = agentActivityRecordStatusEventSchema.parse({
  activity: {
    agent_session_id: SESSION_ID,
    record_status: "unavailable",
  },
  schema_version: 1,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

class FakeSupervisor {
  readonly commands: UtilityCommand[] = [];
  readonly disposed = new Set<() => void>();
  readonly events = new Set<(event: UtilityEvent) => void>();
  readonly ready = new Set<() => void>();

  emit(event: UtilityEvent): void {
    for (const listener of [...this.events]) listener(event);
  }

  generationDisposed(): void {
    for (const listener of [...this.disposed]) listener();
  }

  generationReady(): void {
    for (const listener of [...this.ready]) listener();
  }

  onGenerationDisposed(listener: () => void): () => void {
    this.disposed.add(listener);
    return () => this.disposed.delete(listener);
  }

  onGenerationReady(listener: () => void): () => void {
    this.ready.add(listener);
    return () => this.ready.delete(listener);
  }

  request(command: UtilityCommand): void {
    this.commands.push(command);
  }

  subscribe(listener: (event: UtilityEvent) => void): () => void {
    this.events.add(listener);
    return () => this.events.delete(listener);
  }
}

class FakeFrame implements ResolvedFrame {
  detached = false;
  frameToken = "agent-frame";
  origin = "onepix://app";
  parent: ResolvedFrame | null = null;
  processId = 21;
  routingId = 34;
  top: ResolvedFrame | null = this;
  url = "onepix://app/index.html";

  isDestroyed(): boolean { return false; }
}

class FakeSender implements IpcSender {
  readonly sent: Array<{ channel: string; value: unknown }> = [];
  send(channel: string, value: unknown): void { this.sent.push({ channel, value }); }
}

class FakeLifecycle implements SenderLifecycleAdapter {
  readonly destroyed = new Map<IpcSender, Set<() => void>>();
  readonly navigated = new Map<IpcSender, Set<() => void>>();

  emitNavigation(sender: IpcSender): void {
    for (const listener of [...(this.navigated.get(sender) ?? [])]) listener();
  }

  isDestroyed(): boolean { return false; }
  onDestroyed(sender: IpcSender, listener: () => void): () => void {
    return this.add(this.destroyed, sender, listener);
  }
  onNavigated(sender: IpcSender, listener: () => void): () => void {
    return this.add(this.navigated, sender, listener);
  }

  private add(
    map: Map<IpcSender, Set<() => void>>,
    sender: IpcSender,
    listener: () => void,
  ): () => void {
    const listeners = map.get(sender) ?? new Set();
    listeners.add(listener);
    map.set(sender, listeners);
    return () => listeners.delete(listener);
  }
}

class FakeAgentClient implements AgentIpcClient {
  currentValue = CURRENT;
  readonly disposedListeners = new Set<() => void>();
  readonly statusListeners = new Set<(event: AgentSubscriptionEventV1) => void>();
  planCalls = 0;
  readonly planRequests: unknown[] = [];

  async approveAndStart() { return SESSION; }
  async activityForTask() { return ACTIVITY_VIEW; }
  async cancel() { return SESSION; }
  async current() { return this.currentValue; }
  async plan(request: unknown) { this.planCalls += 1; this.planRequests.push(request); return SESSION; }
  async reject() { return SESSION; }
  async removeDocument() {}
  onGenerationDisposed(listener: () => void): () => void {
    this.disposedListeners.add(listener);
    return () => this.disposedListeners.delete(listener);
  }
  subscribe(listener: (event: AgentSubscriptionEventV1) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  emit(event: AgentSubscriptionEventV1): void {
    for (const listener of [...this.statusListeners]) listener(event);
  }

  generationDisposed(): void {
    for (const listener of [...this.disposedListeners]) listener();
  }
}

describe("AgentUtilityClient", () => {
  it("correlates activity snapshots and forwards strict live activity events", async () => {
    const supervisor = new FakeSupervisor();
    const client = new AgentUtilityClient({
      clock: { now: () => new Date(NOW) },
      nextRequestId: () => "agent_activity_request_0001",
      requestTimeoutMs: 1_000,
      supervisor,
      timer: { clearTimeout() {}, setTimeout() { return 1; } },
    });
    supervisor.generationReady();
    const received: AgentSubscriptionEventV1[] = [];
    client.subscribe((event) => received.push(event));

    const pending = client.activityForTask({ task_id: "task_agent_started" });
    const command = supervisor.commands.at(-1)!;
    expect(command).toMatchObject({
      task_id: "task_agent_started",
      type: "agent.activity-for-task",
    });
    supervisor.emit(utilityEventSchema.parse({
      activity: ACTIVITY_VIEW,
      request_id: command.request_id,
      schema_version: 1,
      timestamp: NOW,
      type: "agent.activity-for-task",
    }));
    supervisor.emit(utilityEventSchema.parse({
      ...ACTIVITY,
      request_id: "activity_unsolicited_1",
      timestamp: NOW,
      type: "agent.activity",
    }));
    supervisor.emit(utilityEventSchema.parse({
      ...ACTIVITY_UNAVAILABLE,
      request_id: "activity_unavailable_unsolicited_1",
      timestamp: NOW,
      type: "agent.activity-unavailable",
    }));

    await expect(pending).resolves.toEqual(ACTIVITY_VIEW);
    expect(received).toEqual([ACTIVITY, ACTIVITY_UNAVAILABLE]);
  });

  it("chunks the maximum supported Agent budget into Node-safe timer delays", async () => {
    const supervisor = new FakeSupervisor();
    const timers: Array<{ callback: () => void; delayMs: number }> = [];
    const client = new AgentUtilityClient({
      clock: { now: () => new Date(NOW) },
      nextRequestId: () => "agent_request_maximum_budget_0001",
      requestTimeoutMs: 1_000,
      supervisor,
      timer: {
        clearTimeout() {},
        setTimeout(callback, delayMs) {
          timers.push({ callback, delayMs });
          return timers.length;
        },
      },
    });
    supervisor.generationReady();

    const pending = client.plan(agentPlanRequestIpcSchema.parse({
      ...GOAL,
      request: {
        ...GOAL.request,
        budget: { ...GOAL.request.budget, max_time_ms: 31_536_000_000 },
      },
    }));

    expect(timers[0]?.delayMs).toBe(2_147_483_647);
    timers[0]?.callback();
    expect(timers[1]?.delayMs).toBe(2_147_483_647);
    client.dispose();
    await expect(pending).rejects.toMatchObject({ code: "interrupted" });
  });

  it("allows budgeted planning and approval work to outlive the short request timeout", async () => {
    const supervisor = new FakeSupervisor();
    const delays: number[] = [];
    let requestSequence = 0;
    const client = new AgentUtilityClient({
      clock: { now: () => new Date(NOW) },
      nextRequestId: () => `agent_request_budget_${String(++requestSequence).padStart(4, "0")}`,
      requestTimeoutMs: 1_000,
      supervisor,
      timer: {
        clearTimeout() {},
        setTimeout(_callback, delayMs) { delays.push(delayMs); return delays.length; },
      },
    });
    supervisor.generationReady();

    const planned = client.plan(GOAL);
    const planCommand = supervisor.commands.at(-1)!;
    expect(delays).toEqual([31_000]);
    supervisor.emit(utilityEventSchema.parse({
      event: STATUS,
      request_id: planCommand.request_id,
      schema_version: 1,
      timestamp: NOW,
      type: "agent.status",
    }));
    await expect(planned).resolves.toEqual(SESSION);

    const approved = client.approveAndStart({
      agent_session_id: SESSION_ID,
      approval_id: "approval-budgeted",
      budget: { ...GOAL.request.budget, max_time_ms: 2_000 },
      bundle_digest: "a".repeat(64),
      context_digest: "b".repeat(64),
      decision: "approved",
      owner_token: OWNER_TOKEN,
      plan_id: `pln_${"c".repeat(32)}`,
      schema_version: 1,
    });
    const approvalCommand = supervisor.commands.at(-1)!;
    expect(delays).toEqual([31_000, 32_000]);
    supervisor.emit(utilityEventSchema.parse({
      event: STATUS,
      request_id: approvalCommand.request_id,
      schema_version: 1,
      timestamp: NOW,
      type: "agent.status",
    }));
    await expect(approved).resolves.toEqual(SESSION);
    client.dispose();
  });

  it("correlates redacted status responses and interrupts pending work on Utility restart", async () => {
    const supervisor = new FakeSupervisor();
    let requestSequence = 0;
    const client = new AgentUtilityClient({
      clock: { now: () => new Date(NOW) },
      nextRequestId: () => `agent_request_${String(++requestSequence).padStart(4, "0")}`,
      requestTimeoutMs: 1_000,
      supervisor,
      timer: { clearTimeout() {}, setTimeout() { return 1; } },
    });
    supervisor.generationReady();
    const statuses: AgentStatusEventV1[] = [];
    client.subscribe((event) => {
      if ("session" in event) statuses.push(event);
    });

    const planned = client.plan(GOAL);
    const planCommand = supervisor.commands.at(-1)!;
    supervisor.emit(utilityEventSchema.parse({
      event: STATUS,
      request_id: planCommand.request_id,
      schema_version: 1,
      timestamp: NOW,
      type: "agent.status",
    }));

    await expect(planned).resolves.toEqual(SESSION);
    expect(statuses).toEqual([STATUS]);
    expect(planCommand).toMatchObject({ request: GOAL, type: "agent.plan" });

    const pending = client.current();
    supervisor.generationDisposed();
    await expect(pending).rejects.toMatchObject({
      code: "interrupted",
      retryable: true,
    } satisfies Partial<AgentUtilityClientError>);
    client.dispose();
    expect(supervisor.events.size + supervisor.ready.size + supervisor.disposed.size).toBe(0);
  });

  it("starts a fresh request identity scope after a Utility generation restart", async () => {
    const supervisor = new FakeSupervisor();
    const client = new AgentUtilityClient({
      clock: { now: () => new Date(NOW) },
      nextRequestId: () => "agent_request_reused",
      requestTimeoutMs: 1_000,
      supervisor,
      timer: { clearTimeout() {}, setTimeout() { return 1; } },
    });
    const completeCurrent = async () => {
      const pending = client.current();
      const command = supervisor.commands.at(-1)!;
      supervisor.emit(utilityEventSchema.parse({
        current: CURRENT,
        request_id: command.request_id,
        schema_version: 1,
        timestamp: NOW,
        type: "agent.current",
      }));
      await expect(pending).resolves.toEqual(CURRENT);
    };

    supervisor.generationReady();
    await completeCurrent();
    supervisor.generationDisposed();
    supervisor.generationReady();
    await completeCurrent();

    expect(supervisor.commands).toHaveLength(2);
    client.dispose();
  });

  it("correlates a structured render-style proposal without executing it", async () => {
    const supervisor = new FakeSupervisor();
    const client = new AgentUtilityClient({
      clock: { now: () => new Date(NOW) },
      nextRequestId: () => "agent_request_render_style",
      requestTimeoutMs: 1_000,
      supervisor,
      timer: { clearTimeout() {}, setTimeout() { return 1; } },
    });
    const bundle = {
      digest: "a".repeat(64),
      id: "onepix.1080x1920.editorial",
      version: "1.0.0",
    };
    const snapshot = renderStyleAgentCatalogSnapshotSchema.parse({
      builtins: [{
        bundle,
        canvas: { dpr: 1, height: 1920, width: 1080 },
        category: "image",
        compatible_inputs: ["image"],
        display_name: "杂志",
        summary: "编辑布局",
        tags: ["editorial"],
        visual_traits: ["warm"],
      }],
      managed: [],
      schema_version: 2,
    });
    const proposal = {
      explanation: "创建暖色副本",
      input: {
        base_bundle: bundle,
        description: "",
        display_name: "暖阳",
        intent: defaultRenderStyleIntent,
        spec: defaultRenderStyleSpec,
      },
      kind: "create" as const,
    };
    supervisor.generationReady();
    const pending = client.proposeRenderStyle({ instruction: "创建暖色样式" }, snapshot);
    const command = supervisor.commands.at(-1)!;
    expect(command).toMatchObject({
      request: { instruction: "创建暖色样式" },
      snapshot,
      type: "agent.render-style-propose",
    });
    supervisor.emit(utilityEventSchema.parse({
      proposal,
      request_id: command.request_id,
      schema_version: 1,
      timestamp: NOW,
      type: "agent.render-style-proposed",
    }));
    await expect(pending).resolves.toEqual(proposal);
    client.dispose();
  });
});

describe("AgentIpcHandlers", () => {
  it("exposes activity only through a validated task lookup", async () => {
    const rawFrame = {};
    const client = new FakeAgentClient();
    const handlers = new AgentIpcHandlers({
      appOrigin: "onepix://app",
      client,
      documentImport: { async importSelectedDocument() { return undefined; } },
      frameResolver: { resolveCurrent: (candidate) => candidate === rawFrame ? new FakeFrame() : undefined },
      senderLifecycle: new FakeLifecycle(),
    });
    handlers.activate();
    const sender = new FakeSender();

    await expect(handlers.routes.get(agentIpcChannels.activityForTask)?.(
      { sender, senderFrame: rawFrame },
      { task_id: "task_agent_started" },
    )).resolves.toEqual({ ok: true, value: ACTIVITY_VIEW });
    await expect(handlers.routes.get(agentIpcChannels.activityForTask)?.(
      { sender, senderFrame: rawFrame },
      { agent_session_id: SESSION_ID },
    )).resolves.toMatchObject({ error: { code: "invalid_request" }, ok: false });
  });

  it("forwards exact Renderer overrides through the strict trusted plan route", async () => {
    const rawFrame = {};
    const client = new FakeAgentClient();
    const handlers = new AgentIpcHandlers({
      appOrigin: "onepix://app",
      client,
      documentImport: { async importSelectedDocument() { return undefined; } },
      frameResolver: { resolveCurrent: (candidate) => candidate === rawFrame ? new FakeFrame() : undefined },
      senderLifecycle: new FakeLifecycle(),
    });
    const selection = {
      model_id: "text-model",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "reviewed-provider",
    } as const;
    const request = {
      ...GOAL,
      request: {
        ...GOAL.request,
        model_overrides: { execution: { text: selection }, planning: selection, schema_version: 1 as const },
      },
    };
    handlers.activate();

    await expect(handlers.routes.get(agentIpcChannels.plan)!(
      { sender: new FakeSender(), senderFrame: rawFrame },
      request,
    )).resolves.toEqual({ ok: true, value: SESSION });

    await expect(handlers.routes.get(agentIpcChannels.plan)!(
      { sender: new FakeSender(), senderFrame: rawFrame },
      {
        ...request,
        request: {
          ...request.request,
          resolved_model_policy: { execution: {}, planning: selection, schema_version: 1 },
        },
      },
    )).resolves.toEqual({ error: { code: "invalid_request", retryable: false }, ok: false });

    expect(client.planRequests).toEqual([request]);
  });

  it("rejects an untrusted frame before invoking Agent services", async () => {
    const client = new FakeAgentClient();
    const handlers = new AgentIpcHandlers({
      appOrigin: "onepix://app",
      client,
      documentImport: { async importSelectedDocument() { return undefined; } },
      frameResolver: { resolveCurrent: () => undefined },
      senderLifecycle: new FakeLifecycle(),
    });
    const route = handlers.routes.get(agentIpcChannels.plan)!;
    await expect(route({ sender: new FakeSender(), senderFrame: {} }, GOAL)).resolves.toEqual({
      error: { code: "unavailable", retryable: true },
      ok: false,
    });
    handlers.activate();

    const response = await route({
      sender: new FakeSender(),
      senderFrame: {},
    }, GOAL);

    expect(response).toEqual({
      error: { code: "untrusted_sender", retryable: false },
      ok: false,
    });
    expect(client.planCalls).toBe(0);
  });

  it("owns one Renderer subscription and releases it on navigation and Utility restart", async () => {
    const rawFrame = {};
    const frame = new FakeFrame();
    const resolver: CurrentFrameResolver = {
      resolveCurrent: (candidate) => candidate === rawFrame ? frame : undefined,
    };
    const lifecycle = new FakeLifecycle();
    const client = new FakeAgentClient();
    const handlers = new AgentIpcHandlers({
      appOrigin: "onepix://app",
      client,
      documentImport: { async importSelectedDocument() { return undefined; } },
      frameResolver: resolver,
      senderLifecycle: lifecycle,
    });
    handlers.activate();
    const first = new FakeSender();
    const second = new FakeSender();
    const request = { agent_session_id: SESSION_ID, owner_token: OWNER_TOKEN };
    const subscribe = handlers.routes.get(agentIpcChannels.subscribe)!;

    await expect(subscribe({ sender: first, senderFrame: rawFrame }, request)).resolves
      .toEqual({ ok: true, value: SESSION });
    await expect(subscribe({ sender: second, senderFrame: rawFrame }, request)).resolves
      .toEqual({ error: { code: "denied", retryable: false }, ok: false });
    client.emit(STATUS);
    client.emit(ACTIVITY);
    expect(first.sent).toEqual([
      { channel: agentIpcChannels.subscribe, value: STATUS },
      { channel: agentIpcChannels.subscribe, value: ACTIVITY },
    ]);
    expect(second.sent).toEqual([]);

    client.currentValue = agentCurrentSessionValueSchema.parse({
      ...CURRENT,
      session: NEXT_SESSION,
    });
    const nextRequest = {
      agent_session_id: NEXT_SESSION.agent_session_id,
      owner_token: NEXT_SESSION.owner_token,
    };
    await expect(subscribe({ sender: first, senderFrame: rawFrame }, nextRequest)).resolves
      .toEqual({ ok: true, value: NEXT_SESSION });
    first.sent.length = 0;
    client.emit(STATUS);
    client.emit(NEXT_STATUS);
    client.emit(ACTIVITY);
    client.emit(NEXT_ACTIVITY);
    expect(first.sent).toEqual([
      { channel: agentIpcChannels.subscribe, value: NEXT_STATUS },
      { channel: agentIpcChannels.subscribe, value: NEXT_ACTIVITY },
    ]);
    expect(client.statusListeners.size).toBe(1);

    lifecycle.emitNavigation(first);
    expect(client.statusListeners.size).toBe(0);
    await expect(subscribe({ sender: second, senderFrame: rawFrame }, nextRequest)).resolves
      .toEqual({ ok: true, value: NEXT_SESSION });
    client.generationDisposed();
    expect(client.statusListeners.size).toBe(0);
    handlers.dispose();
  });

  it("buffers matching live activity while subscription ownership is being verified", async () => {
    const rawFrame = {};
    const frame = new FakeFrame();
    const lifecycle = new FakeLifecycle();
    const client = new FakeAgentClient();
    const current = deferred<typeof CURRENT>();
    client.current = async () => current.promise;
    const handlers = new AgentIpcHandlers({
      appOrigin: "onepix://app",
      client,
      documentImport: { async importSelectedDocument() { return undefined; } },
      frameResolver: {
        resolveCurrent: (candidate) => candidate === rawFrame ? frame : undefined,
      },
      senderLifecycle: lifecycle,
    });
    handlers.activate();
    const sender = new FakeSender();
    const pending = handlers.routes.get(agentIpcChannels.subscribe)!(
      { sender, senderFrame: rawFrame },
      { agent_session_id: SESSION_ID, owner_token: OWNER_TOKEN },
    );

    await Promise.resolve();
    client.emit(ACTIVITY);
    expect(sender.sent).toEqual([]);
    current.resolve(CURRENT);

    await expect(pending).resolves.toEqual({ ok: true, value: SESSION });
    expect(sender.sent).toEqual([
      { channel: agentIpcChannels.subscribe, value: ACTIVITY },
    ]);
    handlers.dispose();
  });
});

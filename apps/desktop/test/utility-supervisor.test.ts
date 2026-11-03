import {
  utilityCommandSchema,
  utilityEventSchema,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";
import { describe, expect, it } from "vitest";

import {
  UtilitySupervisor,
  type SupervisorTimer,
  type UtilityChild,
} from "../src/main/utility-supervisor.js";

class FakeChild implements UtilityChild {
  readonly browserResearchTransfers: Array<{ command: UtilityCommand; port: object }> = [];
  readonly credentialTransfers: Array<{ command: UtilityCommand; port: object }> = [];
  readonly externalSearchTransfers: Array<{ command: UtilityCommand; port: object }> = [];
  readonly messages: UtilityCommand[] = [];
  readonly renderTransfers: Array<{ command: UtilityCommand; port: object }> = [];
  exitOnPostMessage = false;
  exitDuringRegistration = false;
  exitOnKill = false;
  killResult = true;
  killed = 0;
  throwOnExitDisposal: Error | undefined;
  throwOnExitRegistration: Error | undefined;
  throwOnKill: Error | undefined;
  throwOnCredentialTransfer: Error | undefined;
  throwOnMessageDisposal: Error | undefined;
  throwOnMessageRegistration: Error | undefined;
  throwOnPostMessage: Error | undefined;
  private readonly exitListeners = new Set<(code: number | null) => void>();
  private readonly messageListeners = new Set<(value: unknown) => void>();

  exit(code: number | null): void {
    for (const listener of [...this.exitListeners]) {
      listener(code);
    }
  }

  listenerCount(): number {
    return this.exitListeners.size;
  }

  messageListenerCount(): number {
    return this.messageListeners.size;
  }

  emitMessage(value: unknown): void {
    for (const listener of [...this.messageListeners]) {
      listener(value);
    }
  }

  kill(): boolean {
    this.killed += 1;
    if (this.exitOnKill) {
      this.exit(9);
    }
    if (this.throwOnKill !== undefined) {
      throw this.throwOnKill;
    }
    return this.killResult;
  }

  onExit(listener: (code: number | null) => void): () => void {
    this.exitListeners.add(listener);
    if (this.exitDuringRegistration) {
      listener(1);
    }
    if (this.throwOnExitRegistration !== undefined) {
      throw this.throwOnExitRegistration;
    }
    return () => {
      if (this.throwOnExitDisposal !== undefined) {
        throw this.throwOnExitDisposal;
      }
      this.exitListeners.delete(listener);
    };
  }

  onMessage(listener: (value: unknown) => void): () => void {
    this.messageListeners.add(listener);
    if (this.throwOnMessageRegistration !== undefined) {
      throw this.throwOnMessageRegistration;
    }
    return () => {
      if (this.throwOnMessageDisposal !== undefined) {
        throw this.throwOnMessageDisposal;
      }
      this.messageListeners.delete(listener);
    };
  }

  postMessage(message: UtilityCommand): void {
    this.messages.push(message);
    if (this.exitOnPostMessage) {
      this.exit(1);
    }
    if (this.throwOnPostMessage !== undefined) {
      throw this.throwOnPostMessage;
    }
  }

  transferRenderPort(command: UtilityCommand, port: object): void {
    this.renderTransfers.push({ command, port });
  }

  readonly workspaceTransfers: Array<{ command: UtilityCommand; port: object }> = [];
  transferWorkspacePort(command: UtilityCommand, port: object): void { this.workspaceTransfers.push({ command, port }); }
  transferBrowserResearchPort(command: UtilityCommand, port: object): void {
    this.browserResearchTransfers.push({ command, port });
  }

  transferCredentialPort(command: UtilityCommand, port: object): void {
    this.credentialTransfers.push({ command, port });
    if (this.throwOnCredentialTransfer !== undefined) {
      throw this.throwOnCredentialTransfer;
    }
  }

  transferExternalSearchPort(command: UtilityCommand, port: object): void {
    this.externalSearchTransfers.push({ command, port });
  }
}

class FakeTimer implements SupervisorTimer {
  readonly scheduled: Array<{
    callback: () => void;
    cancelled: boolean;
    delayMs: number;
    id: number;
  }> = [];
  throwOnSetTimeout: Error | undefined;
  private nextId = 1;

  clearTimeout(handle: unknown): void {
    const scheduled = this.scheduled.find((item) => item.id === handle);
    if (scheduled !== undefined) {
      scheduled.cancelled = true;
    }
  }

  runNext(): void {
    const scheduled = this.scheduled.find((item) => !item.cancelled);
    if (scheduled === undefined) {
      throw new Error("No timer is scheduled");
    }
    scheduled.cancelled = true;
    scheduled.callback();
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    if (this.throwOnSetTimeout !== undefined) {
      throw this.throwOnSetTimeout;
    }
    const id = this.nextId++;
    this.scheduled.push({ callback, cancelled: false, delayMs, id });
    return id;
  }
}

const startCommand = (requestId: string, taskId: string): UtilityCommand =>
  utilityCommandSchema.parse({
    input: {
      input: { source: `${taskId}.mov` },
      pipeline_id: "asset-based",
      pipeline_version: "1.0.0",
      schema_version: 1,
    },
    request_id: requestId,
    schema_version: 1,
    task_id: taskId,
    timestamp: "2026-07-11T12:00:00.000Z",
    type: "task.start",
  });

const resumeCommand = (requestId: string, taskId: string): UtilityCommand =>
  utilityCommandSchema.parse({
    request_id: requestId,
    schema_version: 1,
    task_id: taskId,
    timestamp: "2026-07-11T12:00:00.000Z",
    type: "task.resume",
  });

const cancelCommand = (requestId: string, taskId: string): UtilityCommand =>
  utilityCommandSchema.parse({
    request_id: requestId,
    schema_version: 1,
    task_id: taskId,
    timestamp: "2026-07-11T12:00:00.000Z",
    type: "task.cancel",
  });

const previewCommand = (requestId: string, taskId: string): UtilityCommand =>
  utilityCommandSchema.parse({
    bundle: {
      digest: "b".repeat(64),
      id: "onepix.320x180.test-card",
      version: "1.0.0",
    },
    expected_canvas: { height: 180, width: 320 },
    parameters: {},
    request_id: requestId,
    resource_grants: {},
    schema_version: 1,
    task_id: taskId,
    timestamp: "2026-07-18T00:00:00.000Z",
    type: "preview.create",
  });

const completedEvent = (requestId: string, taskId: string): UtilityEvent =>
  utilityEventSchema.parse({
    event: {
      event: {
        output: null,
        schema_version: 1,
        sequence: 8,
        timestamp: "2026-07-11T12:34:56.000Z",
        type: "pipeline.completed",
      },
      journal_sequence: 10,
      kind: "pipeline",
      schema_version: 1,
      task_id: taskId,
    },
    request_id: requestId,
    schema_version: 1,
    task_id: taskId,
    timestamp: "2026-07-11T12:34:56.000Z",
    type: "task.event",
  });

function createHarness(isWorkAdmissionBlocked?: () => boolean) {
  const children: FakeChild[] = [];
  const timer = new FakeTimer();
  let nowMs = Date.parse("2026-07-11T12:34:56.000Z");
  const supervisor = new UtilitySupervisor({
    ...(isWorkAdmissionBlocked ? { isWorkAdmissionBlocked } : {}),
    clock: { now: () => new Date(nowMs) },
    createChild: () => {
      const child = new FakeChild();
      children.push(child);
      return child;
    },
    timer,
  });

  return {
    advance: (milliseconds: number) => {
      nowMs += milliseconds;
    },
    children,
    supervisor,
    timer,
  };
}

function activeRestartDelays(timer: FakeTimer): number[] {
  return timer.scheduled
    .filter(({ cancelled }) => !cancelled)
    .map(({ delayMs }) => delayMs);
}

async function flushMicrotasks(): Promise<void> {
  for (let turn = 0; turn < 6; turn += 1) {
    await Promise.resolve();
  }
}

describe("UtilitySupervisor", () => {
  it("counts direct and batch admissions before the first Utility activity event", () => {
    const { supervisor, children } = createHarness(); supervisor.start();
    supervisor.request(startCommand("pending_direct", "task_pending")); expect(supervisor.hasPendingWork()).toBe(true);
    children[0]?.emitMessage(completedEvent("pending_direct", "task_pending")); expect(supervisor.hasPendingWork()).toBe(false);
    const selection = { model_id: "model", profile_id: "provider_profile_01j00000000000000000000001", provider_id: "provider" };
    const command = utilityCommandSchema.parse({ schema_version: 1, request_id: "pending_batch", timestamp: "2026-10-29T00:00:00.000Z",
      type: "batch.start", batch_id: "task_batch", child_task_ids: ["task_batch_child"], input: { schema_version: 2, topics: ["topic"],
        configuration: { n_scenes: 3, speech: { mode: "direct", selection }, text_selection: selection,
          visual: { ...selection, min_prompt_words: 30, max_prompt_words: 60 } } } });
    supervisor.request(command); expect(supervisor.hasPendingWork()).toBe(true);
    children[0]?.exit(1); expect(supervisor.hasPendingWork()).toBe(false);
    supervisor.shutdown();
  });
  it("blocks new work during update installation while keeping health and shutdown available", () => {
    let blocked = false;
    const { supervisor, children } = createHarness(() => blocked);
    supervisor.start();
    blocked = true;
    expect(() => supervisor.request(startCommand("request_update_block", "task_update_block"))).toThrow("Update installation is in progress");
    expect(children[0]?.messages.some(message => message.type === "task.start")).toBe(false);
    expect(() => supervisor.request({ schema_version: 1, timestamp: "2026-10-29T00:00:00.000Z", request_id: "update_health", type: "health.check" })).not.toThrow();
    blocked = false;
    expect(() => supervisor.request(startCommand("request_update_retry", "task_update_retry"))).not.toThrow();
    expect(children[0]?.messages.some(message => message.type === "task.start")).toBe(true);
    supervisor.shutdown();
  });

  it("keeps provider-reference admission fenced across a Utility generation crash", () => {
    const { children, supervisor, timer } = createHarness();
    const reservationId =
      "provider_removal_01j00000000000000000000000" as const;
    let credentialGeneration = 0;
    supervisor.onGenerationReady(() => {
      supervisor.transferCredentialPort({
        request_id:
          `credential_bridge_01j0000000000000000000000${credentialGeneration++}`,
        schema_version: 1,
        timestamp: "2026-07-29T00:00:00.000Z",
        type: "credential.bridge",
      }, {});
    });
    supervisor.start();
    children[0]?.emitMessage({
      request_id: "utility_startup",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "health.ready",
    });
    supervisor.protectProviderRemoval(reservationId);
    expect(() => supervisor.request(
      startCommand("request_blocked_old", "task_blocked_old"),
    )).toThrow("Provider removal is protected");

    expect(() => supervisor.request({
      probe_authorization: { allow_unknown_cost: true, max_calls: 1 },
      model_id: "selected-model",
      profile_id: "provider_profile_01j00000000000000000000000",
      request_id: "provider_request_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-10-22T00:00:00.000Z",
      type: "provider.model-capability-probe",
    })).toThrow("Provider removal is protected");
    children[0]?.exit(9);
    timer.runNext();
    children[1]?.emitMessage({
      request_id: "utility_startup",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "health.ready",
    });
    expect(children[1]?.credentialTransfers).toEqual([]);
    expect(() => supervisor.request(
      resumeCommand("request_blocked_new", "task_blocked_new"),
    )).toThrow("Provider removal is protected");
    expect(() => supervisor.releaseProviderRemoval(
      "provider_removal_01j00000000000000000000001",
    )).toThrow("Provider removal fence is invalid");

    supervisor.releaseProviderRemoval(reservationId);
    expect(children[1]?.credentialTransfers).toHaveLength(1);
    supervisor.request(resumeCommand("request_admitted", "task_admitted"));
    expect(children[1]?.messages.at(-1)).toMatchObject({
      request_id: "request_admitted",
      type: "task.resume",
    });
  });

  it("attaches one fresh credential channel after readiness for every generation and disposes the old generation", () => {
    const { children, supervisor, timer } = createHarness();
    const ports: object[] = [];
    const disposed: number[] = [];
    supervisor.onGenerationReady(() => {
      const port = {};
      ports.push(port);
      supervisor.transferCredentialPort({
        request_id: `credential_bridge_01j0000000000000000000000${ports.length - 1}`,
        schema_version: 1,
        timestamp: "2026-07-29T00:00:00.000Z",
        type: "credential.bridge",
      }, port);
    });
    supervisor.onGenerationDisposed(() => disposed.push(ports.length));

    supervisor.start();
    expect(children[0]?.credentialTransfers).toEqual([]);
    children[0]?.emitMessage({
      request_id: "utility_startup",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "health.ready",
    });
    expect(children[0]?.credentialTransfers).toEqual([
      {
        command: expect.objectContaining({ type: "credential.bridge" }),
        port: ports[0],
      },
    ]);

    children[0]?.emitMessage({
      request_id: "utility_health_1_0",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "health.pong",
    });
    expect(children[0]?.credentialTransfers).toHaveLength(1);
    children[0]?.exit(9);
    expect(disposed).toEqual([1]);

    timer.runNext();
    children[1]?.emitMessage({
      request_id: "utility_startup",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "health.ready",
    });
    expect(children[1]?.credentialTransfers).toHaveLength(1);
    expect(children[1]?.credentialTransfers[0]?.port).toBe(ports[1]);
    expect(ports[1]).not.toBe(ports[0]);

    supervisor.shutdown();
    expect(disposed).toEqual([1, 2]);
  });

  it("rejects credential port transfer before readiness and non-credential commands", () => {
    const { children, supervisor } = createHarness();
    supervisor.start();
    const command = utilityCommandSchema.parse({
      request_id: "credential_bridge_01j00000000000000000000000",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "credential.bridge",
    });

    expect(() => supervisor.transferCredentialPort(command, {})).toThrow(
      "Utility process is not ready",
    );
    children[0]?.emitMessage({
      request_id: "utility_startup",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "health.ready",
    });
    supervisor.transferCredentialPort(command, {});
    expect(children[0]?.credentialTransfers).toHaveLength(1);
    expect(() => supervisor.transferCredentialPort(
      utilityCommandSchema.parse({
        request_id: "health_probe",
        schema_version: 1,
        timestamp: "2026-07-29T00:00:00.000Z",
        type: "health.check",
      }),
      {},
    )).toThrow(/credential\.bridge/iu);
  });

  it.each(["setup", "transfer"] as const)(
    "fails and disposes a generation when credential bridge %s fails after readiness",
    (failure) => {
      const { children, supervisor, timer } = createHarness();
      const events: UtilityEvent[] = [];
      let disposed = 0;
      supervisor.subscribe((event) => events.push(event));
      supervisor.onGenerationDisposed(() => {
        disposed += 1;
      });
      supervisor.onGenerationReady(() => {
        if (failure === "setup") {
          throw new Error("credential bridge setup failed");
        }
        supervisor.transferCredentialPort({
          request_id: "credential_bridge_01j00000000000000000000000",
          schema_version: 1,
          timestamp: "2026-07-29T00:00:00.000Z",
          type: "credential.bridge",
        }, {});
      });

      supervisor.start();
      const child = children[0]!;
      child.exitOnKill = true;
      if (failure === "transfer") {
        child.throwOnCredentialTransfer =
          new Error("credential bridge transfer failed");
      }
      child.emitMessage({
        request_id: "utility_startup",
        schema_version: 1,
        timestamp: "2026-07-29T00:00:00.000Z",
        type: "health.ready",
      });

      expect(supervisor.state).toBe("failed");
      expect(supervisor.isReady()).toBe(false);
      expect(disposed).toBe(1);
      expect(child.killed).toBe(1);
      expect(child.listenerCount()).toBe(0);
      expect(child.messageListenerCount()).toBe(0);
      expect(events).toEqual([]);
      expect(timer.scheduled.filter(({ cancelled }) => !cancelled)).toEqual([]);
    },
  );

  it("transfers only a strict render.bridge command to the live child", () => {
    const { children, supervisor } = createHarness();
    supervisor.start();
    const port = {};
    const command = utilityCommandSchema.parse({
      correlation_id: "correlation_01j00000000000000000000000",
      request_id: "render_01j00000000000000000000000",
      schema_version: 1,
      task_id: "task_01j00000000000000000000000",
      timestamp: "2026-07-18T00:00:00.000Z",
      type: "render.bridge",
    });

    supervisor.transferRenderPort(command, port);

    expect(children[0]?.renderTransfers).toEqual([{ command, port }]);
    expect(() =>
      supervisor.transferRenderPort(
        utilityCommandSchema.parse({
          request_id: "health_probe",
          schema_version: 1,
          timestamp: "2026-07-18T00:00:00.000Z",
          type: "health.check",
        }),
        {},
      ),
    ).toThrow(/render\.bridge/iu);
  });

  it("transfers only a strict workspace bridge after readiness", () => {
    const { children, supervisor } = createHarness();
    supervisor.start();
    const command = utilityCommandSchema.parse({
      request_id: `workspace_bridge_${"a".repeat(26)}`,
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "workspace.bridge",
    });
    expect(() => supervisor.transferWorkspacePort(command, {})).toThrow(
      "Utility process is not ready",
    );
    children[0]?.emitMessage({
      request_id: "utility_startup",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "health.ready",
    });
    const port = {};
    supervisor.transferWorkspacePort(command, port);
    expect(children[0]?.workspaceTransfers).toEqual([{ command, port }]);
    expect(() => supervisor.request(command)).toThrow("Use a transfer method");
  });

  it("transfers only a strict browser research bridge after readiness", () => {
    const { children, supervisor } = createHarness();
    supervisor.start();
    const command = utilityCommandSchema.parse({
      request_id: `browser_bridge_${"a".repeat(26)}`,
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "browser.research.bridge",
    });
    expect(() => supervisor.transferBrowserResearchPort(command, {})).toThrow(
      "Utility process is not ready",
    );
    children[0]?.emitMessage({
      request_id: "utility_startup",
      schema_version: 1,
      timestamp: "2026-07-29T00:00:00.000Z",
      type: "health.ready",
    });
    const port = {};
    supervisor.transferBrowserResearchPort(command, port);
    expect(children[0]?.browserResearchTransfers).toEqual([{ command, port }]);
    expect(() => supervisor.request(command)).toThrow("Use a transfer method");
  });

  it("sends a strict health probe after listeners attach for every child generation", () => {
    const { children, supervisor, timer } = createHarness();

    supervisor.start();
    expect(children[0]?.listenerCount()).toBe(1);
    expect(children[0]?.messageListenerCount()).toBe(1);
    expect(children[0]?.messages).toEqual([
      {
        request_id: "utility_health_1_0",
        schema_version: 1,
        timestamp: "2026-07-11T12:34:56.000Z",
        type: "health.check",
      },
    ]);

    children[0]?.exit(1);
    timer.runNext();
    expect(children[1]?.messages).toEqual([
      {
        request_id: "utility_health_1_1",
        schema_version: 1,
        timestamp: "2026-07-11T12:34:56.000Z",
        type: "health.check",
      },
    ]);
  });

  it("offers one fixed-purpose crash of only the live child", () => {
    const { children, supervisor, timer } = createHarness();
    const events: UtilityEvent[] = [];
    supervisor.subscribe((event) => events.push(event));
    supervisor.start();
    supervisor.request(startCommand("request_crash", "task_crash"));
    const child = children[0];
    if (child !== undefined) {
      child.exitOnKill = true;
    }

    expect(supervisor.crashCurrentChild()).toBe(true);
    expect(supervisor.crashCurrentChild()).toBe(false);
    expect(child?.killed).toBe(1);
    expect(events).toEqual([
      expect.objectContaining({
        request_id: "request_crash",
        task_id: "task_crash",
        type: "task.interrupted",
      }),
    ]);
    expect(activeRestartDelays(timer)).toEqual([0]);
  });

  it("retains a live child when Electron reports that crash termination failed", () => {
    const { children, supervisor, timer } = createHarness();
    supervisor.start();
    const child = children[0];
    if (child === undefined) {
      throw new Error("Expected an initial utility child");
    }
    child.killResult = false;

    expect(supervisor.crashCurrentChild()).toBe(false);
    expect(supervisor.state).toBe("running");
    expect(child.listenerCount()).toBe(1);
    expect(child.messageListenerCount()).toBe(1);

    supervisor.start();
    expect(children).toHaveLength(1);
    child.exit(9);
    expect(supervisor.state).toBe("crashed");
    expect(activeRestartDelays(timer)).toEqual([0]);
    timer.runNext();
    expect(children).toHaveLength(2);
  });

  it("accepts only strict current-child events and derives readiness from health ingress", () => {
    const invalidMessages: string[] = [];
    const children: FakeChild[] = [];
    const timer = new FakeTimer();
    const supervisor = new UtilitySupervisor({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createChild: () => {
        const child = new FakeChild();
        children.push(child);
        return child;
      },
      onInvalidMessage: () => invalidMessages.push("invalid"),
      timer,
    });
    const events: UtilityEvent[] = [];
    supervisor.subscribe((event) => events.push(event));

    supervisor.start();
    const child = children[0];
    expect(supervisor.isReady()).toBe(false);
    expect(child?.messageListenerCount()).toBe(1);

    child?.emitMessage({
      request_id: "health_bad",
      schema_version: 1,
      secret: "must-not-be-forwarded",
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "health.ready",
    });
    expect(invalidMessages).toEqual(["invalid"]);
    expect(events).toEqual([]);
    expect(supervisor.isReady()).toBe(false);

    child?.emitMessage({
      request_id: "utility_startup",
      schema_version: 1,
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "health.ready",
    });
    expect(supervisor.isReady()).toBe(true);
    expect(events.map(({ type }) => type)).toEqual(["health.ready"]);
  });

  it("accepts startup readiness only with the fixed startup correlation ID", () => {
    const { children, supervisor } = createHarness();
    supervisor.start();
    const child = children[0];

    child?.emitMessage({
      request_id: "wrong_startup_generation",
      schema_version: 1,
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "health.ready",
    });
    expect(supervisor.isReady()).toBe(false);

    child?.emitMessage({
      request_id: "utility_startup",
      schema_version: 1,
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "health.ready",
    });
    expect(supervisor.isReady()).toBe(true);
  });

  it("clears readiness on crash and requires health from the restarted current child", () => {
    const { children, supervisor, timer } = createHarness();
    supervisor.start();
    const firstChild = children[0];
    firstChild?.emitMessage({
      request_id: "utility_startup",
      schema_version: 1,
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "health.ready",
    });
    expect(supervisor.isReady()).toBe(true);

    firstChild?.exit(1);
    expect(supervisor.isReady()).toBe(false);
    expect(firstChild?.messageListenerCount()).toBe(0);
    timer.runNext();
    const restartedChild = children[1];
    expect(supervisor.isReady()).toBe(false);

    firstChild?.emitMessage({
      request_id: "stale_health",
      schema_version: 1,
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "health.pong",
    });
    expect(supervisor.isReady()).toBe(false);
    restartedChild?.emitMessage({
      request_id: "health_probe",
      schema_version: 1,
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "health.pong",
    });
    expect(supervisor.isReady()).toBe(false);
    restartedChild?.emitMessage({
      request_id: "utility_health_1_1",
      schema_version: 1,
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "health.pong",
    });
    expect(supervisor.isReady()).toBe(true);
  });

  it("retains original generation events and joins repeated normal closes until the actual exit", async () => {
    const {children,supervisor,timer}=createHarness();let disposed=0,settled=false;const events:UtilityEvent[]=[];
    supervisor.onGenerationDisposed(()=>{disposed++;});supervisor.subscribe(event=>events.push(event));supervisor.start();
    const child=children[0]!;child.emitMessage({schema_version:1,request_id:"utility_startup",timestamp:"2026-07-11T12:34:56.000Z",type:"health.ready"});
    const command={schema_version:1 as const,request_id:"original_shutdown",timestamp:"2026-07-11T12:34:56.000Z",type:"utility.shutdown" as const};
    const original=supervisor.shutdownGracefully(command);void original.then(()=>{settled=true;});
    expect(supervisor.shutdownGracefully(command)).toBe(original);expect(supervisor.isReady()).toBe(false);
    expect(()=>supervisor.request(startCommand("new_ingress","task_new"))).toThrow();
    expect(disposed).toBe(0);expect(timer.scheduled).toEqual([]);await flushMicrotasks();expect(child.killed).toBe(0);expect(settled).toBe(false);
    child.emitMessage({schema_version:1,request_id:"original_progress",timestamp:"2026-07-11T12:34:56.000Z",type:"task.interrupted",task_id:"task_original"});
    expect(events.at(-1)).toMatchObject({type:"task.interrupted",task_id:"task_original"});
    child.exit(0);await original;expect(settled).toBe(true);expect(disposed).toBe(1);expect(child.listenerCount()).toBe(0);
  });

  it("requests graceful shutdown and resolves on child exit without killing", async () => {
    const { children, supervisor } = createHarness();
    supervisor.start();
    const child = children[0];
    child?.emitMessage({
      request_id: "utility_startup",
      schema_version: 1,
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "health.ready",
    });

    const shutdown = supervisor.shutdownGracefully({
      request_id: "shutdown_request",
      schema_version: 1,
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "utility.shutdown",
    });

    expect(supervisor.state).toBe("draining");
    expect(supervisor.isReady()).toBe(false);
    expect(child?.messages.at(-1)?.type).toBe("utility.shutdown");
    expect(child?.killed).toBe(0);
    expect(() => supervisor.request(startCommand("request_late", "task_late"))).toThrow(
      "Utility process is not running",
    );

    child?.exit(0);
    await shutdown;
    expect(child?.listenerCount()).toBe(0);
    expect(child?.messageListenerCount()).toBe(0);
    expect(child?.killed).toBe(0);
  });

  it("does not turn an elapsed grace period into original shutdown settlement", async () => {
    const {children,supervisor,timer}=createHarness();supervisor.start();const child=children[0]!;
    let done=false;const command={schema_version:1 as const,request_id:"shutdown_delayed",timestamp:"2026-07-11T12:34:56.000Z",type:"utility.shutdown" as const};
    const shutdown=supervisor.shutdownGracefully(command);void shutdown.then(()=>{done=true;});
    await flushMicrotasks();expect(timer.scheduled).toEqual([]);expect(done).toBe(false);expect(child.killed).toBe(0);
    supervisor.start();expect(children).toHaveLength(1);expect(child.listenerCount()).toBe(1);
    child.exit(0);await shutdown;expect(done).toBe(true);expect(supervisor.state).toBe("stopped");
  });

  it.each([1,null])("reports an actual original exit %s as unconfirmed drain without restart", async code=>{
    const {children,supervisor,timer}=createHarness();let disposed=0;supervisor.onGenerationDisposed(()=>{disposed++;});supervisor.start();const child=children[0]!;
    const shutdown=supervisor.shutdownGracefully({schema_version:1,request_id:"shutdown_failed",timestamp:"2026-07-11T12:34:56.000Z",type:"utility.shutdown"});
    const rejected=expect(shutdown).rejects.toThrow("original drain was not confirmed");child.exit(code);await rejected;
    expect(supervisor.state).toBe("failed");expect(disposed).toBe(1);expect(child.killed).toBe(0);expect(timer.scheduled).toEqual([]);
  });

  it("keeps explicit process-exit abandonment distinct from normal shutdown join", async()=>{
    const {children,supervisor}=createHarness();supervisor.start();const child=children[0]!;
    const shutdown=supervisor.shutdownGracefully({schema_version:1,request_id:"shutdown_abandon",timestamp:"2026-07-11T12:34:56.000Z",type:"utility.shutdown"});
    const rejected=expect(shutdown).rejects.toThrow("original drain was not confirmed");supervisor.shutdown();await rejected;
    expect(child.listenerCount()).toBe(0);expect(child.messageListenerCount()).toBe(0);
  });

  it("interrupts each active request exactly once and schedules one immediate restart", () => {
    const { children, supervisor, timer } = createHarness();
    const events: UtilityEvent[] = [];
    const unsubscribe = supervisor.subscribe((event) => events.push(event));

    supervisor.start();
    supervisor.request(startCommand("request_a", "task_a"));
    supervisor.request(startCommand("request_b", "task_b"));
    children[0]?.exit(9);
    children[0]?.exit(9);

    expect(supervisor.state).toBe("crashed");
    expect(events).toEqual([
      {
        request_id: "request_a",
        schema_version: 1,
        task_id: "task_a",
        timestamp: "2026-07-11T12:34:56.000Z",
        type: "task.interrupted",
      },
      {
        request_id: "request_b",
        schema_version: 1,
        task_id: "task_b",
        timestamp: "2026-07-11T12:34:56.000Z",
        type: "task.interrupted",
      },
    ]);
    expect(events.every((event) => utilityEventSchema.safeParse(event).success)).toBe(true);
    expect(timer.scheduled.map(({ delayMs }) => delayMs)).toEqual([0]);
    expect(children[0]?.listenerCount()).toBe(0);

    unsubscribe();
  });

  it("tracks preview requests across crashes and clears them on preview terminals", () => {
    const interrupted = createHarness();
    const interruptedEvents: UtilityEvent[] = [];
    interrupted.supervisor.subscribe((event) => interruptedEvents.push(event));
    interrupted.supervisor.start();
    interrupted.supervisor.request(
      previewCommand("request_preview_active", "task_preview_active"),
    );
    interrupted.children[0]?.exit(9);

    expect(interruptedEvents).toContainEqual({
      request_id: "request_preview_active",
      schema_version: 1,
      task_id: "task_preview_active",
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "task.interrupted",
    });

    const completed = createHarness();
    const completedEvents: UtilityEvent[] = [];
    completed.supervisor.subscribe((event) => completedEvents.push(event));
    completed.supervisor.start();
    completed.supervisor.request(
      previewCommand("request_preview_done", "task_preview_done"),
    );
    completed.children[0]?.emitMessage({
      preview: {
        digest: "a".repeat(64),
        expires_at: "2026-07-18T00:05:00.000Z",
        id: "preview_01j00000000000000000000000",
        schema_version: 1,
        task_id: "task_preview_done",
      },
      request_id: "request_preview_done",
      schema_version: 1,
      task_id: "task_preview_done",
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "preview.completed",
    });
    completed.children[0]?.exit(9);

    expect(
      completedEvents.filter(({ type }) => type === "task.interrupted"),
    ).toEqual([]);
    expect(completedEvents.some(({ type }) => type === "preview.completed")).toBe(
      true,
    );
  });

  it("keeps a same-task pipeline active after a preview terminal", () => {
    const { children, supervisor } = createHarness();
    const events: UtilityEvent[] = [];
    supervisor.subscribe((event) => events.push(event));
    supervisor.start();
    supervisor.request(startCommand("request_pipeline_active", "task_shared"));
    supervisor.request(previewCommand("request_preview_done", "task_shared"));
    children[0]?.emitMessage({
      preview: {
        digest: "a".repeat(64),
        expires_at: "2026-07-18T00:05:00.000Z",
        id: "preview_01j00000000000000000000000",
        schema_version: 1,
        task_id: "task_shared",
      },
      request_id: "request_preview_done",
      schema_version: 1,
      task_id: "task_shared",
      timestamp: "2026-07-11T12:34:56.000Z",
      type: "preview.completed",
    });
    children[0]?.exit(9);

    expect(
      events.filter(({ type }) => type === "task.interrupted"),
    ).toEqual([
      {
        request_id: "request_pipeline_active",
        schema_version: 1,
        task_id: "task_shared",
        timestamp: "2026-07-11T12:34:56.000Z",
        type: "task.interrupted",
      },
    ]);
  });

  it("does not re-interrupt a request after its persisted terminal event", () => {
    const { children, supervisor } = createHarness();
    const events: UtilityEvent[] = [];
    supervisor.subscribe((event) => events.push(event));
    supervisor.start();
    supervisor.request(startCommand("request_done", "task_done"));
    children[0]?.emitMessage(completedEvent("request_done", "task_done"));
    children[0]?.exit(9);

    expect(events.filter(({ type }) => type === "task.interrupted")).toEqual([]);
    expect(events.some(({ type }) => type === "task.event")).toBe(true);
  });

  it("uses exponential restart delays capped at 30 seconds", () => {
    const { advance, children, supervisor, timer } = createHarness();
    supervisor.start();

    for (let crash = 0; crash < 8; crash += 1) {
      advance(61_000);
      children.at(-1)?.exit(1);
      timer.runNext();
    }

    expect(timer.scheduled.map(({ delayMs }) => delayMs)).toEqual([
      0,
      1_000,
      2_000,
      4_000,
      8_000,
      16_000,
      30_000,
      30_000,
    ]);
    expect(supervisor.state).toBe("running");
  });

  it("counts a crash exactly 60 seconds old in the rolling failure window", () => {
    const { advance, children, supervisor, timer } = createHarness();
    supervisor.start();

    for (let crash = 0; crash < 5; crash += 1) {
      children.at(-1)?.exit(1);
      if (crash < 4) {
        timer.runNext();
        advance(15_000);
      }
    }

    expect(supervisor.state).toBe("failed");
    expect(timer.scheduled.filter(({ cancelled }) => !cancelled)).toHaveLength(0);
    expect(children).toHaveLength(5);

    supervisor.start();
    expect(supervisor.state).toBe("running");
    expect(children).toHaveLength(6);
  });

  it("isolates throwing subscribers while snapshotting subscription mutation per interruption", () => {
    const { children, supervisor, timer } = createHarness();
    const deliveries: string[] = [];
    const throwingAttempts: string[] = [];
    let unsubscribeMutating: () => void = () => undefined;

    unsubscribeMutating = supervisor.subscribe((event) => {
      deliveries.push(`mutating:${event.request_id}`);
      unsubscribeMutating();
      supervisor.subscribe((nextEvent) => {
        deliveries.push(`added:${nextEvent.request_id}`);
      });
    });
    supervisor.subscribe((event) => {
      throwingAttempts.push(event.request_id);
      throw new Error("subscriber failed");
    });
    supervisor.subscribe((event) => {
      deliveries.push(`stable:${event.request_id}`);
    });

    supervisor.start();
    supervisor.request(startCommand("request_a", "task_a"));
    supervisor.request(startCommand("request_b", "task_b"));

    expect(() => children[0]?.exit(1)).not.toThrow();
    expect(throwingAttempts).toEqual(["request_a", "request_b"]);
    expect(deliveries).toEqual([
      "mutating:request_a",
      "stable:request_a",
      "stable:request_b",
      "added:request_b",
    ]);
    expect(supervisor.state).toBe("crashed");
    expect(timer.scheduled.map(({ delayMs }) => delayMs)).toEqual([0]);
  });

  it("abandons a crash transition when a subscriber shuts down", () => {
    const { children, supervisor, timer } = createHarness();
    const deliveries: string[] = [];
    let claimedLifecycle = false;
    supervisor.subscribe((event) => {
      deliveries.push(`owner:${event.request_id}`);
      if (!claimedLifecycle) {
        claimedLifecycle = true;
        supervisor.shutdown();
      }
    });
    supervisor.subscribe((event) => {
      deliveries.push(`stable:${event.request_id}`);
    });
    supervisor.start();
    supervisor.request(startCommand("request_a", "task_a"));
    supervisor.request(startCommand("request_b", "task_b"));

    children[0]?.exit(1);

    expect(deliveries).toEqual([
      "owner:request_a",
      "stable:request_a",
      "owner:request_b",
      "stable:request_b",
    ]);
    expect(supervisor.state).toBe("stopped");
    expect(activeRestartDelays(timer)).toEqual([]);
    for (const scheduled of timer.scheduled) {
      scheduled.callback();
    }
    expect(children).toHaveLength(1);
    expect(supervisor.state).toBe("stopped");
  });

  it("keeps subscriber shutdown ownership at the fifth-crash boundary", () => {
    const { children, supervisor, timer } = createHarness();
    supervisor.start();
    for (let crash = 0; crash < 4; crash += 1) {
      children.at(-1)?.exit(1);
      timer.runNext();
    }

    supervisor.subscribe(() => supervisor.shutdown());
    supervisor.request(startCommand("request_boundary", "task_boundary"));
    children.at(-1)?.exit(1);

    expect(supervisor.state).toBe("stopped");
    expect(activeRestartDelays(timer)).toEqual([]);
    for (const scheduled of timer.scheduled) {
      scheduled.callback();
    }
    expect(children).toHaveLength(5);
    expect(supervisor.state).toBe("stopped");
  });

  it("gives subscriber start ownership and resets the next crash delay", () => {
    const { children, supervisor, timer } = createHarness();
    let claimedLifecycle = false;
    supervisor.subscribe(() => {
      if (!claimedLifecycle) {
        claimedLifecycle = true;
        supervisor.start();
      }
    });
    supervisor.start();
    supervisor.request(startCommand("request_first", "task_first"));

    children[0]?.exit(1);

    expect(supervisor.state).toBe("running");
    expect(children).toHaveLength(2);
    expect(activeRestartDelays(timer)).toEqual([]);

    supervisor.request(startCommand("request_second", "task_second"));
    children[1]?.exit(1);

    expect(supervisor.state).toBe("crashed");
    expect(activeRestartDelays(timer)).toEqual([0]);
    timer.runNext();
    expect(supervisor.state).toBe("running");
    expect(children).toHaveLength(3);
  });

  it("does not let an old disposer failure override a reentrant start", () => {
    const { children, supervisor, timer } = createHarness();
    supervisor.start();
    const firstChild = children[0];
    if (firstChild === undefined) {
      throw new Error("Expected an initial utility child");
    }
    firstChild.throwOnExitDisposal = new Error("one-shot listener disposal failed");
    supervisor.subscribe(() => {
      firstChild.throwOnExitDisposal = undefined;
      supervisor.start();
    });
    supervisor.request(startCommand("request_disposer", "task_disposer"));

    firstChild.exit(1);

    expect(firstChild.listenerCount()).toBe(0);
    expect(supervisor.state).toBe("running");
    expect(children).toHaveLength(2);
    expect(activeRestartDelays(timer)).toEqual([]);
  });

  it("rolls back failed sends and tracks resume, cancellation, and duplicate request IDs", () => {
    const { children, supervisor } = createHarness();
    const events: UtilityEvent[] = [];
    supervisor.subscribe((event) => events.push(event));
    supervisor.start();
    const child = children[0];
    if (child === undefined) {
      throw new Error("Expected an initial utility child");
    }

    child.throwOnPostMessage = new Error("transport failed");
    expect(() => supervisor.request(startCommand("request_failed", "task_failed"))).toThrow(
      "transport failed",
    );

    child.throwOnPostMessage = undefined;
    supervisor.request(startCommand("request_duplicate", "task_original"));
    child.throwOnPostMessage = new Error("resume transport failed");
    expect(() =>
      supervisor.request(resumeCommand("request_duplicate", "task_should_roll_back")),
    ).toThrow("resume transport failed");

    child.throwOnPostMessage = undefined;
    supervisor.request(resumeCommand("request_duplicate", "task_resumed"));
    supervisor.request(startCommand("request_cancel", "task_cancel"));
    child.throwOnPostMessage = new Error("cancel transport failed");
    expect(() => supervisor.request(cancelCommand("request_cancel", "task_cancel"))).toThrow(
      "cancel transport failed",
    );

    child.throwOnPostMessage = undefined;
    supervisor.request(cancelCommand("request_cancel", "task_cancel"));
    child.exit(1);

    expect(events).toEqual([
      expect.objectContaining({
        request_id: "request_duplicate",
        task_id: "task_resumed",
        type: "task.interrupted",
      }),
    ]);
  });

  it("validates requests and cancels pending restarts during shutdown", () => {
    const { children, supervisor, timer } = createHarness();
    supervisor.start();

    expect(() =>
      supervisor.request({
        request_id: "request_bad",
        schema_version: 1,
        timestamp: "2026-07-11T12:00:00.000Z",
        type: "health.check",
        unexpected: true,
      } as unknown as UtilityCommand),
    ).toThrow();
    expect(children[0]?.messages.map(({ type }) => type)).toEqual(["health.check"]);

    children[0]?.exit(1);
    supervisor.shutdown();
    timer.scheduled[0]?.callback();

    expect(supervisor.state).toBe("stopped");
    expect(timer.scheduled[0]?.cancelled).toBe(true);
    expect(children).toHaveLength(1);
  });

  it("interrupts a request when its child exits synchronously during send", () => {
    const { children, supervisor } = createHarness();
    const events: UtilityEvent[] = [];
    supervisor.subscribe((event) => events.push(event));
    supervisor.start();
    const child = children[0];
    if (child !== undefined) {
      child.exitOnPostMessage = true;
    }

    supervisor.request(startCommand("request_sync", "task_sync"));

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      request_id: "request_sync",
      task_id: "task_sync",
      type: "task.interrupted",
    });
  });

  it("treats a child exit during onExit registration as a crash", () => {
    const children: FakeChild[] = [];
    const timer = new FakeTimer();
    const supervisor = new UtilitySupervisor({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createChild: () => {
        const child = new FakeChild();
        if (children.length === 0) {
          child.exitDuringRegistration = true;
        }
        children.push(child);
        return child;
      },
      timer,
    });

    expect(() => supervisor.start()).not.toThrow();
    expect(supervisor.state).toBe("crashed");
    expect(timer.scheduled.map(({ delayMs }) => delayMs)).toEqual([0]);

    timer.runNext();
    expect(supervisor.state).toBe("running");
    expect(children).toHaveLength(2);
  });

  it("contains an initial createChild failure until an explicit retry succeeds", () => {
    const timer = new FakeTimer();
    const child = new FakeChild();
    let createAttempts = 0;
    const supervisor = new UtilitySupervisor({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createChild: () => {
        createAttempts += 1;
        if (createAttempts === 1) {
          throw new Error("create failed");
        }
        return child;
      },
      timer,
    });

    expect(() => supervisor.start()).not.toThrow();
    expect(supervisor.state).toBe("failed");
    expect(timer.scheduled).toHaveLength(0);

    supervisor.start();
    expect(supervisor.state).toBe("running");
    expect(createAttempts).toBe(2);
  });

  it("kills a partially initialized child after onExit registration fails", () => {
    const children: FakeChild[] = [];
    const timer = new FakeTimer();
    const supervisor = new UtilitySupervisor({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createChild: () => {
        const child = new FakeChild();
        if (children.length === 0) {
          child.throwOnExitRegistration = new Error("listener registration failed");
        }
        children.push(child);
        return child;
      },
      timer,
    });

    expect(() => supervisor.start()).not.toThrow();
    expect(supervisor.state).toBe("failed");
    expect(children[0]?.killed).toBe(1);
    expect(timer.scheduled).toHaveLength(0);

    children[0]!.throwOnExitRegistration = undefined;
    children[0]!.exitOnKill = true;
    supervisor.start();
    expect(supervisor.state).toBe("running");
    expect(children).toHaveLength(2);
  });

  it("retains a partially initialized child when its cleanup kill must be retried", () => {
    const children: FakeChild[] = [];
    const timer = new FakeTimer();
    const supervisor = new UtilitySupervisor({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createChild: () => {
        const child = new FakeChild();
        if (children.length === 0) {
          child.throwOnExitRegistration = new Error("listener registration failed");
          child.throwOnKill = new Error("partial cleanup failed");
        }
        children.push(child);
        return child;
      },
      timer,
    });

    expect(() => supervisor.start()).not.toThrow();
    expect(supervisor.state).toBe("failed");
    expect(children[0]?.killed).toBe(1);

    const partialChild = children[0];
    if (partialChild === undefined) {
      throw new Error("Expected a partially initialized utility child");
    }
    partialChild.throwOnKill = undefined;
    partialChild.throwOnExitRegistration = undefined;
    partialChild.exitOnKill = true;
    supervisor.start();

    expect(partialChild.killed).toBe(2);
    expect(supervisor.state).toBe("running");
    expect(children).toHaveLength(2);
  });

  it("fails recovery when an exit disposer cannot detach, then retries cleanup on start", () => {
    const { children, supervisor, timer } = createHarness();
    supervisor.start();
    const firstChild = children[0];
    if (firstChild === undefined) {
      throw new Error("Expected an initial utility child");
    }
    firstChild.throwOnExitDisposal = new Error("listener disposal failed");

    expect(() => firstChild.exit(1)).not.toThrow();
    expect(supervisor.state).toBe("failed");
    expect(timer.scheduled).toHaveLength(0);

    firstChild.throwOnExitDisposal = undefined;
    supervisor.start();
    expect(supervisor.state).toBe("running");
    expect(children).toHaveLength(2);
  });

  it("fails recovery when scheduling a restart throws and allows an explicit retry", () => {
    const { children, supervisor, timer } = createHarness();
    supervisor.start();
    timer.throwOnSetTimeout = new Error("timer failed");

    expect(() => children[0]?.exit(1)).not.toThrow();
    expect(supervisor.state).toBe("failed");
    expect(timer.scheduled).toHaveLength(0);

    timer.throwOnSetTimeout = undefined;
    supervisor.start();
    expect(supervisor.state).toBe("running");
    expect(children).toHaveLength(2);
  });

  it("fails a restart callback when child creation fails and only retries explicitly", () => {
    const children: FakeChild[] = [];
    const timer = new FakeTimer();
    let createAttempts = 0;
    const supervisor = new UtilitySupervisor({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createChild: () => {
        createAttempts += 1;
        if (createAttempts === 2) {
          throw new Error("restart create failed");
        }
        const child = new FakeChild();
        children.push(child);
        return child;
      },
      timer,
    });
    supervisor.start();

    children[0]?.exit(1);
    expect(() => timer.runNext()).not.toThrow();
    expect(supervisor.state).toBe("failed");
    expect(children).toHaveLength(1);

    supervisor.start();
    expect(supervisor.state).toBe("running");
    expect(children).toHaveLength(2);
  });

  it("kills a partially initialized child after restart listener registration fails", () => {
    const children: FakeChild[] = [];
    const timer = new FakeTimer();
    let createAttempts = 0;
    const supervisor = new UtilitySupervisor({
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      createChild: () => {
        createAttempts += 1;
        const child = new FakeChild();
        if (createAttempts === 2) {
          child.throwOnExitRegistration = new Error("restart listener failed");
        }
        children.push(child);
        return child;
      },
      timer,
    });
    supervisor.start();

    children[0]?.exit(1);
    expect(() => timer.runNext()).not.toThrow();
    expect(supervisor.state).toBe("failed");
    expect(children[1]?.killed).toBe(1);

    children[1]!.throwOnExitRegistration = undefined;
    children[1]!.exitOnKill = true;
    supervisor.start();
    expect(supervisor.state).toBe("running");
    expect(children).toHaveLength(3);
  });

  it("preserves a child for a later shutdown retry when kill throws", () => {
    const { children, supervisor } = createHarness();
    supervisor.start();
    const child = children[0];
    if (child === undefined) {
      throw new Error("Expected an initial utility child");
    }
    child.throwOnKill = new Error("kill failed");

    expect(() => supervisor.shutdown()).not.toThrow();
    expect(supervisor.state).toBe("stopped");
    expect(child.killed).toBe(1);

    child.throwOnKill = undefined;
    supervisor.shutdown();
    expect(child.killed).toBe(2);
  });

  it("ignores repeated restart callbacks and stale child exits", () => {
    const { children, supervisor, timer } = createHarness();
    const events: UtilityEvent[] = [];
    supervisor.subscribe((event) => events.push(event));
    supervisor.start();
    supervisor.request(startCommand("request_stale", "task_stale"));
    const firstChild = children[0];
    if (firstChild === undefined) {
      throw new Error("Expected an initial utility child");
    }

    firstChild.exit(1);
    const firstRestart = timer.scheduled[0];
    firstRestart?.callback();
    firstRestart?.callback();
    firstChild.exit(1);

    expect(children).toHaveLength(2);
    expect(events).toHaveLength(1);
    expect(supervisor.state).toBe("running");
  });

  it("kills a live child and removes listeners on shutdown", () => {
    const { children, supervisor } = createHarness();
    supervisor.start();
    const child = children[0];

    supervisor.shutdown();
    supervisor.shutdown();

    expect(child?.killed).toBe(1);
    expect(child?.listenerCount()).toBe(0);
    expect(supervisor.state).toBe("stopped");
  });
});

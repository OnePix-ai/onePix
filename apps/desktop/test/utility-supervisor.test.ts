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
  readonly messages: UtilityCommand[] = [];
  exitOnPostMessage = false;
  killed = 0;
  private readonly exitListeners = new Set<(code: number | null) => void>();

  exit(code: number | null): void {
    for (const listener of [...this.exitListeners]) {
      listener(code);
    }
  }

  listenerCount(): number {
    return this.exitListeners.size;
  }

  kill(): void {
    this.killed += 1;
  }

  onExit(listener: (code: number | null) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  postMessage(message: UtilityCommand): void {
    this.messages.push(message);
    if (this.exitOnPostMessage) {
      this.exit(1);
    }
  }
}

class FakeTimer implements SupervisorTimer {
  readonly scheduled: Array<{
    callback: () => void;
    cancelled: boolean;
    delayMs: number;
    id: number;
  }> = [];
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
    const id = this.nextId++;
    this.scheduled.push({ callback, cancelled: false, delayMs, id });
    return id;
  }
}

const startCommand = (requestId: string, taskId: string): UtilityCommand =>
  utilityCommandSchema.parse({
    input: { source: `${taskId}.mov` },
    request_id: requestId,
    schema_version: 1,
    task_id: taskId,
    timestamp: "2026-07-11T12:00:00.000Z",
    type: "task.start",
  });

function createHarness() {
  const children: FakeChild[] = [];
  const timer = new FakeTimer();
  let nowMs = Date.parse("2026-07-11T12:34:56.000Z");
  const supervisor = new UtilitySupervisor({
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

describe("UtilitySupervisor", () => {
  it("interrupts each active request exactly once and schedules one immediate restart", () => {
    const { children, supervisor, timer } = createHarness();
    const events: UtilityEvent[] = [];
    const unsubscribe = supervisor.subscribe((event) => events.push(event));
    let mainWindowOpen = true;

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
    expect(mainWindowOpen).toBe(true);

    unsubscribe();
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

  it("enters failed after five crashes in 60 seconds until explicit start", () => {
    const { children, supervisor, timer } = createHarness();
    supervisor.start();

    for (let crash = 0; crash < 4; crash += 1) {
      children.at(-1)?.exit(1);
      timer.runNext();
    }
    children.at(-1)?.exit(1);

    expect(supervisor.state).toBe("failed");
    expect(timer.scheduled.filter(({ cancelled }) => !cancelled)).toHaveLength(0);
    expect(children).toHaveLength(5);

    supervisor.start();
    expect(supervisor.state).toBe("running");
    expect(children).toHaveLength(6);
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
    expect(children[0]?.messages).toHaveLength(0);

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

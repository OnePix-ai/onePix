import { describe, expect, it } from "vitest";

import {
  FairProviderSemaphore,
  ProviderConcurrencyRegistry,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";

const DEADLINE = 10_000;
const SNAPSHOT_ID = `provider_snapshot_${"a".repeat(64)}` as const;
const KEY = `${SNAPSHOT_ID}:openai:text` as const;

function deferred<T>(): {
  promise: Promise<T>;
  reject(reason: unknown): void;
  resolve(value: T): void;
} {
  let reject!: (reason: unknown) => void;
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    reject = rejectPromise;
    resolve = resolvePromise;
  });
  return { promise, reject, resolve };
}

function manualClock(now = 0): ProviderSemaphoreClock & {
  advanceTo(value: number): void;
  pendingTimers(): number;
} {
  let current = now;
  let nextId = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();

  return {
    now: () => current,
    setTimeout: (callback, delayMs) => {
      const id = nextId;
      nextId += 1;
      timers.set(id, { at: current + delayMs, callback });
      return id;
    },
    clearTimeout: (id) => { timers.delete(id as number); },
    advanceTo: (value) => {
      current = value;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= current)
          .sort(([left], [right]) => left - right)[0];
        if (due === undefined) return;
        timers.delete(due[0]);
        due[1].callback();
      }
    },
    pendingTimers: () => timers.size,
  };
}

describe("FairProviderSemaphore", () => {
  it("starts waiters FIFO under limit two and releases permits after rejection", async () => {
    const semaphore = new FairProviderSemaphore(2, manualClock());
    const order: number[] = [];
    const gates = [deferred<number>(), deferred<number>(), deferred<number>(), deferred<number>()];
    const thirdStarted = deferred<void>();
    const fourthStarted = deferred<void>();
    const signal = new AbortController().signal;
    const jobs = [0, 1, 2, 3].map((index) => semaphore.run(
      { deadline_at_ms: DEADLINE, signal },
      async () => {
        order.push(index);
        if (index === 1) throw new Error("fixed failure");
        if (index === 2) thirdStarted.resolve();
        if (index === 3) fourthStarted.resolve();
        await gates[index]!.promise;
        return index;
      },
    ));

    void jobs[1]!.catch(() => undefined);
    await thirdStarted.promise;
    expect(order).toEqual([0, 1, 2]);
    expect(semaphore.active).toBe(2);
    expect(semaphore.queued).toBe(1);

    gates[0]!.resolve(0);
    await fourthStarted.promise;
    expect(order).toEqual([0, 1, 2, 3]);

    gates[2]!.resolve(2);
    gates[3]!.resolve(3);
    await expect(Promise.allSettled(jobs)).resolves.toHaveLength(4);
    expect(semaphore.active).toBe(0);
    expect(semaphore.queued).toBe(0);
  });

  it("rejects cancellation before acquisition without starting the operation", async () => {
    const controller = new AbortController();
    controller.abort();
    const semaphore = new FairProviderSemaphore(1, manualClock());
    let started = false;

    await expect(semaphore.run(
      { deadline_at_ms: DEADLINE, signal: controller.signal },
      async () => { started = true; return "unexpected"; },
    )).rejects.toMatchObject({ failure: { code: "CANCELLED" } });

    expect(started).toBe(false);
    expect(semaphore.active).toBe(0);
    expect(semaphore.queued).toBe(0);
  });

  it("removes a cancelled queued waiter and starts the next waiter", async () => {
    const clock = manualClock();
    const semaphore = new FairProviderSemaphore(1, clock);
    const gate = deferred<void>();
    const queuedController = new AbortController();
    const order: string[] = [];
    const active = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => { order.push("active"); await gate.promise; },
    );
    const cancelled = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: queuedController.signal },
      async () => { order.push("cancelled"); },
    );
    const next = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => { order.push("next"); },
    );

    expect(semaphore.queued).toBe(2);
    queuedController.abort();
    await expect(cancelled).rejects.toMatchObject({ failure: { code: "CANCELLED" } });
    expect(semaphore.queued).toBe(1);
    expect(clock.pendingTimers()).toBe(1);

    gate.resolve();
    await expect(Promise.all([active, next])).resolves.toEqual([undefined, undefined]);
    expect(order).toEqual(["active", "next"]);
    expect(semaphore.active).toBe(0);
    expect(semaphore.queued).toBe(0);
    expect(clock.pendingTimers()).toBe(0);
  });

  it("rejects a queued waiter when its absolute deadline expires", async () => {
    const clock = manualClock();
    const semaphore = new FairProviderSemaphore(1, clock);
    const gate = deferred<void>();
    const active = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => { await gate.promise; },
    );
    const queued = semaphore.run(
      { deadline_at_ms: 50, signal: new AbortController().signal },
      async () => { throw new Error("must not start"); },
    );

    expect(semaphore.queued).toBe(1);
    clock.advanceTo(50);
    await expect(queued).rejects.toMatchObject({ failure: { code: "TIMEOUT" } });
    expect(semaphore.queued).toBe(0);
    expect(clock.pendingTimers()).toBe(0);

    gate.resolve();
    await expect(active).resolves.toBeUndefined();
    expect(semaphore.active).toBe(0);
  });

  it("releases one permit when a callback throws synchronously", async () => {
    const semaphore = new FairProviderSemaphore(1, manualClock());
    const started: string[] = [];
    const failed = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      () => { started.push("failed"); throw new Error("fixed failure"); },
    );
    const next = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => { started.push("next"); return "ok"; },
    );

    await expect(failed).rejects.toThrow("fixed failure");
    await expect(next).resolves.toBe("ok");
    expect(started).toEqual(["failed", "next"]);
    expect(semaphore.active).toBe(0);
  });

  it("releases each permit at most once when a callback settles repeatedly", async () => {
    const semaphore = new FairProviderSemaphore(1, manualClock());
    const first = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      () => new Promise<string>((resolve) => { resolve("first"); resolve("again"); }),
    );
    const second = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => "second",
    );
    const third = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => "third",
    );

    await expect(Promise.all([first, second, third])).resolves.toEqual(["first", "second", "third"]);
    expect(semaphore.active).toBe(0);
    expect(semaphore.queued).toBe(0);
  });

  it.each([0, -1, 1.5, Number.POSITIVE_INFINITY])(
    "rejects invalid limit %s",
    (limit) => {
      expect(() => new FairProviderSemaphore(limit, manualClock())).toThrow();
    },
  );
});

describe("ProviderConcurrencyRegistry", () => {
  it("rejects a reused snapshot provider capability key with a different limit", async () => {
    const registry = new ProviderConcurrencyRegistry(manualClock());
    await expect(registry.run(
      KEY,
      2,
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => "first",
    )).resolves.toBe("first");

    await expect(registry.run(
      KEY,
      3,
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => "second",
    )).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
  });
});

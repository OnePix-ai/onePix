import { describe, expect, it } from "vitest";

import {
  FairProviderSemaphore,
  ProviderConcurrencyRegistry,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";

const DEADLINE = 10_000;
const SNAPSHOT_ID = `provider_snapshot_${"a".repeat(64)}` as const;
const PROFILE_A = "provider_profile_01j00000000000000000000000";
const PROFILE_B = "provider_profile_01j00000000000000000000001";
const KEY = `${SNAPSHOT_ID}:${PROFILE_A}:text` as const;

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
          .sort(([leftId, left], [rightId, right]) => left.at - right.at || leftId - rightId)[0];
        if (due === undefined) return;
        timers.delete(due[0]);
        due[1].callback();
      }
    },
    pendingTimers: () => timers.size,
  };
}

function undefinedHandleClock(): ProviderSemaphoreClock & {
  clearCalls(): readonly unknown[];
  fireTimer(index: number): void;
  setCalls(): number;
} {
  const callbacks: Array<() => void> = [];
  const clears: unknown[] = [];

  return {
    now: () => 0,
    setTimeout: (callback) => {
      callbacks.push(callback);
      return undefined;
    },
    clearTimeout: (handle) => { clears.push(handle); },
    clearCalls: () => clears,
    fireTimer: (index) => { callbacks[index]!(); },
    setCalls: () => callbacks.length,
  };
}

function recordingAbortSignal(): {
  abort(): void;
  added(): number;
  removed(): number;
  signal: AbortSignal;
} {
  const controller = new AbortController();
  let addCount = 0;
  let removeCount = 0;
  const signal = new Proxy(controller.signal, {
    get(target, property) {
      if (property === "addEventListener") {
        return (
          type: string,
          listener: EventListenerOrEventListenerObject | null,
          options?: boolean | AddEventListenerOptions,
        ) => {
          addCount += 1;
          if (listener !== null) target.addEventListener(type, listener, options);
        };
      }
      if (property === "removeEventListener") {
        return (
          type: string,
          listener: EventListenerOrEventListenerObject | null,
          options?: boolean | EventListenerOptions,
        ) => {
          removeCount += 1;
          if (listener !== null) target.removeEventListener(type, listener, options);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as AbortSignal;

  return {
    abort: () => { controller.abort(); },
    added: () => addCount,
    removed: () => removeCount,
    signal,
  };
}

describe("manual semaphore clock", () => {
  it("runs due timers by deadline and only then timer ID", () => {
    const clock = manualClock();
    const order: string[] = [];
    clock.setTimeout(() => { order.push("later"); }, 10);
    clock.setTimeout(() => { order.push("earlier"); }, 5);
    clock.setTimeout(() => { order.push("same-deadline"); }, 5);

    clock.advanceTo(10);

    expect(order).toEqual(["earlier", "same-deadline", "later"]);
  });
});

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

  it("releases before a successful caller continuation observes the semaphore", async () => {
    const semaphore = new FairProviderSemaphore(1, manualClock());
    const firstGate = deferred<void>();
    const secondGate = deferred<void>();
    let secondStarted = false;
    const first = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => { await firstGate.promise; return "first"; },
    );
    const second = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => { secondStarted = true; await secondGate.promise; return "second"; },
    );

    firstGate.resolve();
    expect(await first).toBe("first");

    expect(secondStarted).toBe(true);
    expect(semaphore.active).toBe(1);
    expect(semaphore.queued).toBe(0);

    secondGate.resolve();
    await expect(second).resolves.toBe("second");
  });

  it("releases before a rejected caller continuation observes the semaphore", async () => {
    const semaphore = new FairProviderSemaphore(1, manualClock());
    const firstGate = deferred<void>();
    const secondGate = deferred<void>();
    let secondStarted = false;
    const first = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => { await firstGate.promise; throw new Error("fixed failure"); },
    );
    const second = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => { secondStarted = true; await secondGate.promise; return "second"; },
    );

    firstGate.resolve();
    let failure: unknown;
    try {
      await first;
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);

    expect(secondStarted).toBe(true);
    expect(semaphore.active).toBe(1);
    expect(semaphore.queued).toBe(0);

    secondGate.resolve();
    await expect(second).resolves.toBe("second");
  });

  it("does not acquire an aborted waiter when a permit is released", async () => {
    const semaphore = new FairProviderSemaphore(1, manualClock());
    const activeGate = deferred<void>();
    const controller = new AbortController();
    const started: string[] = [];
    const active = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => { started.push("active"); await activeGate.promise; },
    );
    const aborted = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: controller.signal },
      async () => { started.push("aborted"); },
    );
    const next = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => { started.push("next"); },
    );

    controller.abort();
    activeGate.resolve();
    await expect(active).resolves.toBeUndefined();
    await expect(next).resolves.toBeUndefined();
    await expect(aborted).rejects.toMatchObject({ failure: { code: "CANCELLED" } });

    expect(started).toEqual(["active", "next"]);
  });

  it("does not acquire an expired waiter when its timer and permit race", async () => {
    const clock = manualClock();
    const semaphore = new FairProviderSemaphore(1, clock);
    const activeGate = deferred<void>();
    let expiredStarted = false;
    const active = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => { await activeGate.promise; },
    );
    const expired = semaphore.run(
      { deadline_at_ms: 50, signal: new AbortController().signal },
      async () => { expiredStarted = true; },
    );

    clock.advanceTo(50);
    activeGate.resolve();
    await expect(active).resolves.toBeUndefined();
    await expect(expired).rejects.toMatchObject({ failure: { code: "TIMEOUT" } });

    expect(expiredStarted).toBe(false);
    expect(semaphore.active).toBe(0);
    expect(semaphore.queued).toBe(0);
  });

  it("balances queued abort listener registration and removal", async () => {
    const semaphore = new FairProviderSemaphore(1, manualClock());
    const activeGate = deferred<void>();
    const request = recordingAbortSignal();
    const active = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => { await activeGate.promise; },
    );
    const queued = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: request.signal },
      async () => { throw new Error("must not start"); },
    );

    expect(request.added()).toBe(1);
    request.abort();
    await expect(queued).rejects.toMatchObject({ failure: { code: "CANCELLED" } });
    expect(request.removed()).toBe(1);

    activeGate.resolve();
    await expect(active).resolves.toBeUndefined();
    expect(request.added()).toBe(request.removed());
  });

  it("clears an undefined timer handle and ignores its stale callback after acquisition", async () => {
    const clock = undefinedHandleClock();
    const semaphore = new FairProviderSemaphore(1, clock);
    const activeGate = deferred<void>();
    const nextGate = deferred<void>();
    const nextStarted = deferred<void>();
    const active = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => { await activeGate.promise; },
    );
    const next = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => { nextStarted.resolve(); await nextGate.promise; },
    );

    activeGate.resolve();
    await nextStarted.promise;
    clock.fireTimer(0);

    expect(clock.clearCalls()).toEqual([undefined]);
    expect(clock.setCalls()).toBe(1);

    nextGate.resolve();
    await expect(Promise.all([active, next])).resolves.toEqual([undefined, undefined]);
  });

  it("releases one permit when an adversarial thenable settles both paths", async () => {
    const semaphore = new FairProviderSemaphore(1, manualClock());
    const nextGate = deferred<void>();
    let nextStarted = false;
    const first = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      () => ({
        then(resolve: (value: string) => void, reject: (reason: unknown) => void) {
          resolve("first");
          reject(new Error("second settlement"));
        },
      }) as unknown as Promise<string>,
    );
    const second = semaphore.run(
      { deadline_at_ms: DEADLINE, signal: new AbortController().signal },
      async () => { nextStarted = true; await nextGate.promise; return "second"; },
    );

    expect(await first).toBe("first");
    expect(nextStarted).toBe(true);
    expect(semaphore.active).toBe(1);
    expect(semaphore.queued).toBe(0);

    nextGate.resolve();
    await expect(second).resolves.toBe("second");
  });

  it.each([0, -1, 1.5, Number.POSITIVE_INFINITY])(
    "rejects invalid limit %s",
    (limit) => {
      expect(() => new FairProviderSemaphore(limit, manualClock())).toThrow();
    },
  );
});

describe("ProviderConcurrencyRegistry", () => {
  it("isolates two profiles while sharing one profile operation limit", async () => {
    const registry = new ProviderConcurrencyRegistry(manualClock());
    const firstGate = deferred<void>();
    const secondGate = deferred<void>();
    const starts: string[] = [];
    const request = {
      deadline_at_ms: DEADLINE,
      signal: new AbortController().signal,
    };
    const first = registry.run(KEY, 1, request, async () => {
      starts.push("profile-a:first");
      await firstGate.promise;
    });
    const queued = registry.run(KEY, 1, request, async () => {
      starts.push("profile-a:second");
    });
    const independent = registry.run(
      `${SNAPSHOT_ID}:${PROFILE_B}:text`,
      1,
      request,
      async () => {
        starts.push("profile-b:first");
        await secondGate.promise;
      },
    );

    expect(starts).toEqual(["profile-a:first", "profile-b:first"]);
    firstGate.resolve();
    await expect(queued).resolves.toBeUndefined();
    expect(starts).toEqual([
      "profile-a:first",
      "profile-b:first",
      "profile-a:second",
    ]);
    secondGate.resolve();
    await expect(Promise.all([first, independent])).resolves.toEqual([
      undefined,
      undefined,
    ]);
  });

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

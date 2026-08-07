import { describe, expect, it } from "vitest";

import { orderedMapBounded } from "../src/standard/scheduler.js";

function deferred<T = void>() {
  let reject!: (reason?: unknown) => void;
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    reject = rejectPromise;
    resolve = resolvePromise;
  });
  return { promise, reject, resolve };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("Timed out waiting for scheduler state");
}

describe("orderedMapBounded", () => {
  it("bounds starts, restores input order, and reports completed work", async () => {
    const releases = Array.from({ length: 4 }, () => deferred());
    let active = 0;
    let maxActive = 0;
    const progress: number[] = [];
    const execution = orderedMapBounded(
      [0, 1, 2, 3],
      2,
      async (index) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await releases[index]!.promise;
        active -= 1;
        return `frame-${index}`;
      },
      {
        onComplete: (completed, total) => void progress.push(completed / total),
        signal: new AbortController().signal,
      },
    );

    await waitFor(() => active === 2);
    releases[1]!.resolve();
    await waitFor(() => progress.length === 1);
    releases[0]!.resolve();
    await waitFor(() => progress.length === 2);
    releases[3]!.resolve();
    releases[2]!.resolve();

    await expect(execution).resolves.toEqual([
      "frame-0",
      "frame-1",
      "frame-2",
      "frame-3",
    ]);
    expect(maxActive).toBe(2);
    expect(progress).toEqual([0.25, 0.5, 0.75, 1]);
  });

  it("stops admission at the first failure and awaits every admitted promise", async () => {
    const releases = [deferred(), deferred()];
    const firstFailure = new Error("first failure");
    const siblingFailure = new Error("sibling failure");
    const started: number[] = [];
    const settled: number[] = [];
    let executionSettled = false;

    const execution = orderedMapBounded(
      [0, 1, 2, 3],
      2,
      async (_value, index, signal) => {
        started.push(index);
        try {
          if (index === 0) {
            await releases[0]!.promise;
            throw firstFailure;
          }
          await new Promise<void>((resolve) => {
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
          await releases[1]!.promise;
          throw siblingFailure;
        } finally {
          settled.push(index);
        }
      },
      {
        onComplete: () => undefined,
        signal: new AbortController().signal,
      },
    );
    void execution.finally(() => {
      executionSettled = true;
    }).catch(() => undefined);

    await waitFor(() => started.length === 2);
    releases[0]!.resolve();
    await waitFor(() => settled.includes(0));
    expect(executionSettled).toBe(false);
    expect(started).toEqual([0, 1]);
    releases[1]!.resolve();

    await expect(execution).rejects.toBe(firstFailure);
    expect(settled.sort()).toEqual([0, 1]);
    expect(started).toEqual([0, 1]);
  });

  it("aborts supported siblings without leaking an unhandled rejection", async () => {
    const firstFailure = new Error("first failure");
    const siblingFailure = new Error("late sibling failure");
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => void unhandled.push(reason);
    process.on("unhandledRejection", listener);

    try {
      await expect(orderedMapBounded(
        [0, 1, 2],
        2,
        async (_value, index, signal) => {
          if (index === 0) throw firstFailure;
          await new Promise<void>((resolve) => {
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
          throw siblingFailure;
        },
        {
          onComplete: () => undefined,
          signal: new AbortController().signal,
        },
      )).rejects.toBe(firstFailure);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", listener);
    }
  });

  it("stops admission and awaits admitted workers on caller cancellation", async () => {
    const controller = new AbortController();
    const started: number[] = [];
    const settled: number[] = [];
    const execution = orderedMapBounded(
      [0, 1, 2],
      2,
      async (_value, index, signal) => {
        started.push(index);
        try {
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener(
              "abort",
              () => reject(new DOMException("Aborted", "AbortError")),
              { once: true },
            );
          });
        } finally {
          settled.push(index);
        }
      },
      { onComplete: () => undefined, signal: controller.signal },
    );

    await waitFor(() => started.length === 2);
    controller.abort();

    await expect(execution).rejects.toMatchObject({ name: "AbortError" });
    expect(started).toEqual([0, 1]);
    expect(settled.sort()).toEqual([0, 1]);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 9])(
    "rejects invalid or out-of-range limit %s instead of clamping",
    async (limit) => {
      await expect(orderedMapBounded(
        [1],
        limit,
        async (value) => value,
        {
          onComplete: () => undefined,
          signal: new AbortController().signal,
        },
      )).rejects.toThrow(new TypeError("Invalid concurrency limit"));
    },
  );

  it("returns one frozen empty result without reporting phantom work", async () => {
    const progress: number[] = [];
    const result = await orderedMapBounded(
      [],
      1,
      async (value) => value,
      {
        onComplete: (completed) => void progress.push(completed),
        signal: new AbortController().signal,
      },
    );

    expect(result).toEqual([]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(progress).toEqual([]);
  });
});

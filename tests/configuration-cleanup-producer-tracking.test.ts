import { expect, it } from "vitest";
import { CleanupProducerTracker } from "./support/configuration-cleanup-producer-tracking.js";

it("awaits the actual original producer and work it starts during shutdown before drain", async () => {
  const tracker = new CleanupProducerTracker();
  const original = Promise.withResolvers<void>();
  const late = Promise.withResolvers<void>();
  const order: string[] = [];
  const originalPromise = original.promise.then(() => {
    order.push("original");
    tracker.track(late.promise.then(() => { order.push("late"); }));
  });
  expect(tracker.track(originalPromise)).toBe(originalPromise);
  const shutdown = tracker.waitForQuiescence().then(() => { order.push("drain"); });
  await Promise.resolve();
  expect(order).toEqual([]);
  original.resolve();
  await originalPromise;
  expect(order).toEqual(["original"]);
  late.resolve();
  await shutdown;
  expect(order).toEqual(["original", "late", "drain"]);
  expect(tracker.pendingCount).toBe(0);
});

it("consumes rejected original work without replacing its rejection", async () => {
  const tracker = new CleanupProducerTracker();
  const original = Promise.reject(Error("original_failure"));
  expect(tracker.track(original)).toBe(original);
  await expect(original).rejects.toThrow("original_failure");
  await tracker.waitForQuiescence();
  expect(tracker.pendingCount).toBe(0);
});
it("reentrant fixture shutdown retains the same original held stop and captured root", async () => {
  const module = await import("./support/configuration-cleanup-producer-tracking.js");
  const original = Promise.withResolvers<void>();
  const capturedRoot = "original-root";
  let activeRoot = capturedRoot;
  const calls: string[] = [];
  const stop = (module as any).retainCleanupOriginalShutdown(() => {
    calls.push(capturedRoot);
    return original.promise;
  });
  const first = stop();
  expect(first).toBe(original.promise);
  activeRoot = "next-root";
  const second = stop();
  expect(second).toBe(first);
  expect(calls).toEqual(["original-root"]);
  expect(activeRoot).toBe("next-root");
  let settled = false;
  void second.then(() => { settled = true; }, () => undefined);
  await Promise.resolve();
  expect(settled).toBe(false);
  original.reject(Error("original-stop-failure"));
  await expect(first).rejects.toThrow("original-stop-failure");
  await expect(second).rejects.toThrow("original-stop-failure");
});

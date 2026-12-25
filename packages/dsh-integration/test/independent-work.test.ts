import { expect, it } from "vitest";
import * as dsh from "../src/index.js";

it("replenishes the DSH pool without waiting on slower unrelated work", async () => {
  const release = Promise.withResolvers<void>();
  const order: number[] = [];
  const started = Promise.withResolvers<void>();
  const result = dsh.runIndependentWork([
    async () => { order.push(0); await release.promise; },
    async () => { order.push(1); started.resolve(); },
    async () => { order.push(2); release.resolve(); },
  ], 2, new AbortController().signal);
  await started.promise;
  await result;
  expect(order).toEqual([0, 1, 2]);
});

it("drains active work and stops scheduling on cancellation", async () => {
  const controller = new AbortController();
  const events: string[] = [];
  const first = Promise.withResolvers<void>();
  const result = dsh.runIndependentWork([
    async signal => {
      events.push("start");
      await first.promise;
      expect(signal.aborted).toBe(true);
      events.push("drained");
    },
    async () => { controller.abort(Error("cancelled")); first.resolve(); },
    async () => { events.push("unexpected"); },
  ], 2, controller.signal);
  await expect(result).rejects.toThrow("cancelled");
  expect(events).toEqual(["start","drained"]);
});

it("propagates the original failure without dispatching further operations", async () => {
  const failure = Error("configuration changed");
  let started = 0;
  await expect(dsh.runIndependentWork([
    async () => { started++; throw failure; },
    async () => { started++; },
  ], 1, new AbortController().signal)).rejects.toBe(failure);
  expect(started).toBe(1);
});

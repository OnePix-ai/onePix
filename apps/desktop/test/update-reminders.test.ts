import type { UpdateStatusV1 } from "@onepix/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createUpdateReminderScheduler } from "../src/main/update-reminders.js";

const version = "0.2.0";
const newerVersion = "0.3.0";
const base = { current_version: "0.1.0", schema_version: 1 } as const;

function ready(target = version): UpdateStatusV1 {
  return { ...base, state: "ready", version: target };
}

function harness(counts = new Map<string, number>()) {
  const state = { busy: false, foreground: true, status: ready() };
  const incrementReminderCount = vi.fn(async (target: string) => {
    const count = counts.get(target) ?? 0;
    if (count >= 2) return false;
    counts.set(target, count + 1);
    return true;
  });
  const releaseReminderCount = vi.fn(async (target: string) => {
    counts.set(target, (counts.get(target) ?? 0) - 1);
  });
  const getReminderCount = vi.fn((target: string): number | Promise<number> => counts.get(target) ?? 0);
  const offerReminder = vi.fn((_target: string): boolean | Promise<boolean> => true);
  const scheduler = createUpdateReminderScheduler({
    getStatus: () => state.status,
    isForeground: () => state.foreground,
    isBusy: () => state.busy,
    getReminderCount,
    incrementReminderCount,
    releaseReminderCount,
    offerReminder,
  });
  return { state, counts, scheduler, getReminderCount, incrementReminderCount, releaseReminderCount, offerReminder };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("desktop update reminders", () => {
  it("offers at the first foreground idle refresh and ignores future versions in the same session", async () => {
    const { state, scheduler, counts, offerReminder, getReminderCount } = harness();
    state.foreground = false;
    state.busy = true;
    scheduler.refresh();
    state.foreground = true;
    scheduler.refresh();
    expect(offerReminder).not.toHaveBeenCalled();
    expect(getReminderCount).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);

    offerReminder.mockImplementationOnce(() => {
      scheduler.refresh();
      return true;
    });
    state.busy = false;
    scheduler.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(offerReminder).toHaveBeenCalledExactlyOnceWith(version);
    expect(counts.get(version)).toBe(1);

    state.status = ready(newerVersion);
    scheduler.refresh();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(offerReminder).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("polls for task completion when no activity event refreshes the scheduler", async () => {
    const { state, scheduler, offerReminder } = harness();
    state.status = { ...base, state: "deferred", reason: "active_tasks", version };
    state.busy = true;
    scheduler.refresh();
    state.busy = false;
    await vi.advanceTimersByTimeAsync(749);
    expect(offerReminder).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(offerReminder).toHaveBeenCalledExactlyOnceWith(version);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves a two-offer per-version limit across instances and lets a new version qualify", async () => {
    const counts = new Map<string, number>();
    for (const expectedCount of [1, 2]) {
      const { scheduler, offerReminder } = harness(counts);
      scheduler.refresh();
      await vi.advanceTimersByTimeAsync(0);
      expect(offerReminder).toHaveBeenCalledExactlyOnceWith(version);
      expect(counts.get(version)).toBe(expectedCount);
      scheduler.dispose();
    }
    const { state, scheduler, offerReminder, incrementReminderCount } = harness(counts);
    scheduler.refresh();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(incrementReminderCount).not.toHaveBeenCalled();
    expect(offerReminder).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    state.status = ready(newerVersion);
    scheduler.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(offerReminder).toHaveBeenCalledExactlyOnceWith(newerVersion);
    expect(counts.get(newerVersion)).toBe(1);
  });

  it("waits through an automatic download and offers once the installer is ready", async () => {
    const { state, scheduler, offerReminder, incrementReminderCount } = harness();
    const release = { automatic_download: true } as const;
    state.status = { ...base, state: "available", release, version };
    scheduler.refresh();
    state.status = { ...base, state: "downloading", percent: 50, release, version };
    scheduler.refresh();
    await vi.advanceTimersByTimeAsync(750);
    expect(incrementReminderCount).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    state.status = { ...base, state: "ready", release, version };
    scheduler.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(offerReminder).toHaveBeenCalledExactlyOnceWith(version);
  });

  it("preserves a pending reservation when the same version moves from available to ready", async () => {
    const { state, scheduler, counts, offerReminder, incrementReminderCount, releaseReminderCount } = harness();
    const reservation = Promise.withResolvers<boolean>();
    incrementReminderCount.mockReturnValueOnce(reservation.promise);
    state.status = { ...base, state: "available", version };
    scheduler.refresh();
    await vi.advanceTimersByTimeAsync(0);
    state.status = ready();
    scheduler.refresh();
    counts.set(version, 1);
    reservation.resolve(true);
    await vi.advanceTimersByTimeAsync(0);

    expect(incrementReminderCount).toHaveBeenCalledExactlyOnceWith(version);
    expect(releaseReminderCount).not.toHaveBeenCalled();
    expect(offerReminder).toHaveBeenCalledExactlyOnceWith(version);
  });

  it("rechecks foreground after an asynchronous count read before reserving", async () => {
    const { state, scheduler, getReminderCount, incrementReminderCount, offerReminder } = harness();
    const count = Promise.withResolvers<number>();
    getReminderCount.mockReturnValueOnce(count.promise);
    scheduler.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(getReminderCount).toHaveBeenCalledExactlyOnceWith(version);
    state.foreground = false;
    count.resolve(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(incrementReminderCount).not.toHaveBeenCalled();
    expect(offerReminder).not.toHaveBeenCalled();

    state.foreground = true;
    scheduler.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(offerReminder).toHaveBeenCalledExactlyOnceWith(version);
  });

  it.each(["background", "busy", "new version", "disposed"] as const)(
    "releases a persisted reservation if it became %s before the prompt",
    async change => {
      const { state, scheduler, counts, offerReminder, incrementReminderCount, releaseReminderCount } = harness();
      const reservation = Promise.withResolvers<boolean>();
      incrementReminderCount.mockReturnValueOnce(reservation.promise);
      scheduler.refresh();
      await vi.advanceTimersByTimeAsync(0);
      expect(incrementReminderCount).toHaveBeenCalledExactlyOnceWith(version);
      if (change === "background") state.foreground = false;
      if (change === "busy") state.busy = true;
      if (change === "new version") state.status = ready(newerVersion);
      if (change === "disposed") scheduler.dispose();
      scheduler.refresh();
      counts.set(version, 1);
      reservation.resolve(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(offerReminder).not.toHaveBeenCalled();
      expect(releaseReminderCount).toHaveBeenCalledExactlyOnceWith(version);
      expect(counts.get(version)).toBe(0);
      if (change === "disposed") {
        expect(vi.getTimerCount()).toBe(0);
      } else if (change === "new version") {
        await vi.advanceTimersByTimeAsync(750);
        expect(offerReminder).toHaveBeenCalledExactlyOnceWith(newerVersion);
      }
    },
  );

  it("retries failed persistence and returns a reservation when the dialog could not be offered", async () => {
    const { scheduler, counts, incrementReminderCount, releaseReminderCount, offerReminder } = harness();
    incrementReminderCount.mockRejectedValueOnce(new Error("settings temporarily unavailable"));
    offerReminder.mockReturnValueOnce(false);
    scheduler.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(offerReminder).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(750);
    expect(offerReminder).toHaveBeenCalledTimes(1);
    expect(releaseReminderCount).toHaveBeenCalledExactlyOnceWith(version);
    expect(counts.get(version)).toBe(0);
    await vi.advanceTimersByTimeAsync(750);
    expect(offerReminder).toHaveBeenCalledTimes(2);
    expect(counts.get(version)).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels an outstanding poll on dispose", async () => {
    const { state, scheduler, offerReminder } = harness();
    state.busy = true;
    scheduler.refresh();
    expect(vi.getTimerCount()).toBe(1);
    scheduler.dispose();
    state.busy = false;
    scheduler.refresh();
    await vi.advanceTimersByTimeAsync(750);
    expect(offerReminder).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels an outstanding poll for the launch after a user dismisses a native offer", async () => {
    const { state, scheduler, offerReminder } = harness();
    state.busy = true;
    scheduler.refresh();
    expect(vi.getTimerCount()).toBe(1);

    scheduler.suppressForLaunch();
    state.busy = false;
    state.status = ready(newerVersion);
    scheduler.refresh();
    await vi.advanceTimersByTimeAsync(750);
    expect(offerReminder).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns a pending reservation after launch suppression and drains it on dispose", async () => {
    const { scheduler, counts, incrementReminderCount, releaseReminderCount, offerReminder } = harness();
    const reservation = Promise.withResolvers<boolean>();
    incrementReminderCount.mockReturnValueOnce(reservation.promise);
    scheduler.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(incrementReminderCount).toHaveBeenCalledExactlyOnceWith(version);

    scheduler.suppressForLaunch();
    const onDispose = vi.fn();
    const disposal = scheduler.dispose().then(onDispose);
    await vi.advanceTimersByTimeAsync(0);
    expect(onDispose).not.toHaveBeenCalled();

    counts.set(version, 1);
    reservation.resolve(true);
    await disposal;
    expect(offerReminder).not.toHaveBeenCalled();
    expect(releaseReminderCount).toHaveBeenCalledExactlyOnceWith(version);
    expect(counts.get(version)).toBe(0);
  });

  it("awaits reservation rollback if disposed before the prompt", async () => {
    const { scheduler, counts, incrementReminderCount, releaseReminderCount, offerReminder } = harness();
    const reservation = Promise.withResolvers<boolean>();
    const rollback = Promise.withResolvers<void>();
    incrementReminderCount.mockReturnValueOnce(reservation.promise);
    releaseReminderCount.mockReturnValueOnce(rollback.promise);
    scheduler.refresh();
    await vi.advanceTimersByTimeAsync(0);

    const onDispose = vi.fn();
    const disposal = Promise.resolve(scheduler.dispose()).then(onDispose);
    await vi.advanceTimersByTimeAsync(0);
    expect(onDispose).not.toHaveBeenCalled();

    counts.set(version, 1);
    reservation.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(releaseReminderCount).toHaveBeenCalledExactlyOnceWith(version);
    expect(onDispose).not.toHaveBeenCalled();
    counts.set(version, 0);
    rollback.resolve();
    await disposal;
    expect(offerReminder).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("disposes without waiting for the response to an already dispatched offer", async () => {
    const { scheduler, offerReminder, counts, releaseReminderCount } = harness();
    const response = Promise.withResolvers<boolean>();
    offerReminder.mockReturnValueOnce(response.promise);
    scheduler.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(offerReminder).toHaveBeenCalledExactlyOnceWith(version);

    await scheduler.dispose();
    expect(counts.get(version)).toBe(1);
    expect(releaseReminderCount).not.toHaveBeenCalled();
    response.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

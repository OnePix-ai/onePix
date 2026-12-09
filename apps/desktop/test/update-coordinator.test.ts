import type { UpdateStatusV1 } from "@onepix/contracts";
import { describe, expect, it } from "vitest";

import {
  UpdateAdapterFailure,
  UpdateCoordinator,
  type AdapterUpdateEvent,
  type AdapterUpdateObservation,
  type UpdateAdapter,
} from "../src/main/update-coordinator.js";

interface Deferred<Value> {
  readonly promise: Promise<Value>;
  reject(reason: unknown): void;
  resolve(value: Value): void;
}

function deferred<Value>(): Deferred<Value> {
  let reject!: (reason: unknown) => void;
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
    reject = rejectPromise;
    resolve = resolvePromise;
  });
  return { promise, reject, resolve };
}

class FakeUpdateAdapter implements UpdateAdapter {
  readonly listeners = new Set<(event: AdapterUpdateEvent) => void>();
  readonly checkPlans: Array<Promise<AdapterUpdateObservation>> = [];
  checkCalls = 0;
  disposeCalls = 0;
  downloadCalls: string[] = [];
  openedInstallers: string[] = [];
  cancelledDownloads: string[] = [];
  canCancelDownload = false;
  downloadPlan: Promise<void> = Promise.resolve();
  installCalls = 0;
  installPlan: Promise<never> = new Promise(() => undefined);

  check(): Promise<AdapterUpdateObservation> {
    this.checkCalls += 1;
    return this.checkPlans.shift() ?? Promise.resolve({
      channel: "stable",
      generation: this.checkCalls,
      state: "available",
      version: "0.2.0",
    });
  }

  async dispose(): Promise<void> {
    this.disposeCalls += 1;
    this.listeners.clear();
  }

  download(version: string): Promise<void> {
    this.downloadCalls.push(version);
    return this.downloadPlan;
  }

  cancelDownload(version: string): boolean {
    this.cancelledDownloads.push(version);
    return this.canCancelDownload;
  }

  async openInstaller(version: string): Promise<void> {
    this.openedInstallers.push(version);
  }

  install(): Promise<never> {
    this.installCalls += 1;
    return this.installPlan;
  }

  subscribe(listener: (event: AdapterUpdateEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event: AdapterUpdateEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }
}

function harness(automaticDownload = false, channel: "stable" | "rc" = "stable") {
  const adapter = new FakeUpdateAdapter();
  const activity: {
    active: boolean;
    failure: Error | undefined;
    isActive(): boolean;
  } = {
    active: false,
    failure: undefined,
    isActive() {
      if (activity.failure !== undefined) throw activity.failure;
      return activity.active;
    },
  };
  const privateLogs: Array<{ details: Readonly<Record<string, unknown>>; event: string }> = [];
  const coordinator = new UpdateCoordinator({
    activity,
    adapter,
    automaticDownload,
    channel,
    currentVersion: channel === "rc" ? "0.1.0-rc.1" : "0.1.0",
    logger: {
      error(event, details) {
        privateLogs.push({ details, event });
      },
    },
  });
  return { activity, adapter, coordinator, privateLogs };
}

async function readyHarness() {
  const result = harness();
  await result.coordinator.check();
  const operation = result.coordinator.download();
  result.adapter.emit({
    channel: "stable",
    generation: 1,
    integrity: "verified",
    signature: "verified",
    type: "downloaded",
    version: "0.2.0",
  });
  await operation;
  expect(result.coordinator.get().state).toBe("ready");
  return result;
}

describe("UpdateCoordinator", () => {
  it("binds an RC installation to a newer stable release and checks its actual channel through install", async () => {
    const {adapter, coordinator} = harness(false,"rc");
    const version = "0.1.0";
    adapter.checkPlans.push(Promise.resolve({generation:1,channel:"stable",state:"available",version,release:{manual_install:true}}));
    await expect(coordinator.check()).resolves.toMatchObject({state:"available",version});
    await coordinator.download();
    adapter.emit({type:"installer-downloaded",generation:1,channel:"stable",integrity:"verified",version});
    expect(coordinator.get()).toMatchObject({state:"ready",version});
    await coordinator.restartAndInstall();
    expect(adapter.openedInstallers).toEqual([version]);
  });

  it("dismisses the reminder while preserving the actionable update", async () => {
    const { adapter, coordinator } = harness();
    const available = await coordinator.check();
    expect(coordinator.offerReminder("0.2.0")).toBe(true);
    const observed: UpdateStatusV1[] = [];
    coordinator.subscribe(status => observed.push(status));

    expect(coordinator.dismissReminder()).toEqual(available);
    expect(coordinator.get()).toEqual(available);
    expect(coordinator.dismissReminder()).toEqual(available);
    expect(observed).toEqual([available]);
    expect(adapter.downloadCalls).toEqual([]);
    await coordinator.dispose();
  });

  it("rejects cached installer proof for an offer without the manual install contract", async () => {
    const { adapter, coordinator } = harness();
    const observation = {
      cachedInstaller: "verified", channel: "stable", generation: 1, state: "available", version: "0.2.0",
    } as const;
    adapter.checkPlans.push(Promise.resolve(observation));
    expect(await coordinator.check()).toMatchObject({ state: "error", code: "STATE" });
    expect(adapter.installCalls).toBe(0);
    expect(adapter.downloadCalls).toEqual([]);
    await coordinator.dispose();
  });

  it("downloads a public installer automatically and opens it only after verified readiness and consent", async () => {
    const { adapter, coordinator, activity } = harness(true);
    adapter.checkPlans.push(Promise.resolve({
      channel: "stable", generation: 1, state: "available", version: "0.2.0", release: { manual_install: true },
    }));
    expect(await coordinator.check()).toMatchObject({
      state: "downloading", release: { manual_install: true, automatic_download: true },
    });
    expect(adapter.downloadCalls).toEqual(["0.2.0"]);
    expect(adapter.openedInstallers).toEqual([]);
    adapter.emit({ type: "installer-downloaded", channel: "stable", generation: 1,
      version: "0.2.0", integrity: "verified" });
    expect(coordinator.get()).toMatchObject({ state: "ready" });
    activity.active = true;
    expect(await coordinator.restartAndInstall()).toMatchObject({ state: "deferred" });
    expect(adapter.openedInstallers).toEqual([]);
    activity.active = false;
    expect(await coordinator.restartAndInstall()).toMatchObject({ state: "ready" });
    expect(adapter.openedInstallers).toEqual(["0.2.0"]);
    expect(adapter.installCalls).toBe(0);
    await coordinator.dispose();
  });

  it("uses the ongoing preference to start a known offer without checking again", async () => {
    const { adapter, coordinator } = harness();
    expect(await coordinator.check()).toMatchObject({ state: "available" });
    expect(adapter.downloadCalls).toEqual([]);

    coordinator.setAutomaticDownload(true);

    expect(adapter.checkCalls).toBe(1);
    expect(adapter.downloadCalls).toEqual(["0.2.0"]);
    expect(coordinator.get()).toMatchObject({ state: "downloading", release: { automatic_download: true } });
    await coordinator.dispose();
  });

  it.each([false, true])("revokes an automatic attempt without overwriting a replacement manual one (public=%s)", async manualInstall => {
    const { adapter, coordinator, privateLogs } = harness(true);
    const original = deferred<void>();
    adapter.downloadPlan = original.promise;
    adapter.canCancelDownload = true;
    adapter.checkPlans.push(Promise.resolve({
      channel: "stable",
      generation: 1,
      state: "available",
      version: "0.2.0",
      ...(manualInstall ? { release: { manual_install: true as const } } : {}),
    }));
    expect(await coordinator.check()).toMatchObject({ state: "downloading" });

    coordinator.setAutomaticDownload(false);

    expect(adapter.cancelledDownloads).toEqual(["0.2.0"]);
    expect(coordinator.get()).toMatchObject({ state: "available", version: "0.2.0" });
    expect(coordinator.get()).not.toMatchObject({ release: { automatic_download: true } });

    const replacement = deferred<void>();
    adapter.downloadPlan = replacement.promise;
    const downloading = coordinator.download();
    original.reject(new UpdateAdapterFailure("NETWORK", true));
    await Promise.resolve();
    await Promise.resolve();

    expect(coordinator.get()).toMatchObject({ state: "downloading", version: "0.2.0" });
    expect(adapter.downloadCalls).toEqual(["0.2.0", "0.2.0"]);
    expect(privateLogs).toEqual([]);
    adapter.emit({
      channel: "stable",
      generation: 1,
      integrity: "verified",
      version: "0.2.0",
      ...(manualInstall
        ? { type: "installer-downloaded" as const }
        : { type: "downloaded" as const, signature: "verified" as const }),
    });
    replacement.resolve();
    expect(await downloading).toMatchObject({ state: "ready" });
  });

  it("does not retain an attempt canceled in a synchronous progress callback", async () => {
    const { adapter, coordinator } = harness(true);
    const original = deferred<void>();
    adapter.canCancelDownload = true;
    adapter.downloadPlan = original.promise;
    const download = adapter.download.bind(adapter);
    adapter.download = (version) => {
      const result = download(version);
      if (adapter.downloadCalls.length === 1) {
        adapter.emit({ generation: 1, percent: 20, type: "download-progress", version });
      }
      return result;
    };
    const unsubscribe = coordinator.subscribe(status => {
      if (status.state === "downloading" && status.percent === 20) {
        coordinator.setAutomaticDownload(false);
      }
    });

    expect(await coordinator.check()).toMatchObject({ state: "available", version: "0.2.0" });
    expect(adapter.cancelledDownloads).toEqual(["0.2.0"]);
    adapter.downloadPlan = Promise.resolve();
    const replacement = coordinator.download();

    expect(adapter.downloadCalls).toEqual(["0.2.0", "0.2.0"]);
    original.reject(new UpdateAdapterFailure("NETWORK", true));
    await replacement;
    unsubscribe();
  });

  it("does not cancel a manually started transfer when the preference changes", async () => {
    const { adapter, coordinator } = harness();
    const pending = deferred<void>();
    adapter.downloadPlan = pending.promise;
    adapter.canCancelDownload = true;
    await coordinator.check();
    const downloading = coordinator.download();

    coordinator.setAutomaticDownload(true);
    coordinator.setAutomaticDownload(false);

    expect(adapter.cancelledDownloads).toEqual([]);
    expect(adapter.downloadCalls).toEqual(["0.2.0"]);
    expect(coordinator.get()).toMatchObject({ state: "downloading", version: "0.2.0" });
    expect(coordinator.get()).not.toMatchObject({ release: { automatic_download: true } });
    pending.resolve();
    await downloading;
  });

  it("keeps verified readiness when automatic download is switched off", async () => {
    const { adapter, coordinator } = harness(true);
    await coordinator.check();
    adapter.emit({
      type: "downloaded",
      channel: "stable",
      generation: 1,
      integrity: "verified",
      signature: "verified",
      version: "0.2.0",
    });

    coordinator.setAutomaticDownload(false);

    expect(adapter.cancelledDownloads).toEqual([]);
    expect(coordinator.get()).toMatchObject({ state: "ready", version: "0.2.0" });
    expect(coordinator.get()).not.toMatchObject({ release: { automatic_download: true } });
    await coordinator.restartAndInstall();
    expect(adapter.installCalls).toBe(1);
  });

  it("reoffers only an actionable version and clears the reminder on the next transition", async () => {
    const { activity, adapter, coordinator } = harness();
    expect(coordinator.offerReminder("0.2.0")).toBe(false);
    await coordinator.check();
    expect(coordinator.offerReminder("0.9.0")).toBe(false);
    expect(coordinator.offerReminder("0.2.0")).toBe(true);
    expect(coordinator.get()).toMatchObject({ state: "available", reminder: true });

    await coordinator.download();
    expect(coordinator.get()).not.toHaveProperty("reminder");
    expect(coordinator.offerReminder("0.2.0")).toBe(false);
    adapter.emit({
      type: "downloaded",
      channel: "stable",
      generation: 1,
      integrity: "verified",
      signature: "verified",
      version: "0.2.0",
    });
    expect(coordinator.offerReminder("0.2.0")).toBe(true);
    expect(coordinator.get()).toMatchObject({ state: "ready", reminder: true });
    activity.active = true;
    expect(await coordinator.restartAndInstall()).not.toHaveProperty("reminder");
    expect(coordinator.offerReminder("0.2.0")).toBe(true);
    expect(coordinator.get()).toMatchObject({ state: "deferred", reminder: true });
  });

  it("does not accept an unsigned installer event for the managed signed update path", async () => {
    const { adapter, coordinator } = harness(true);
    expect(await coordinator.check()).toMatchObject({ state: "downloading" });
    adapter.emit({ type: "installer-downloaded", channel: "stable", generation: 1,
      version: "0.2.0", integrity: "verified" });
    expect(coordinator.get()).toMatchObject({ state: "error", code: "STATE" });
    await coordinator.restartAndInstall();
    expect(adapter.installCalls).toBe(0);
    expect(adapter.openedInstallers).toEqual([]);
    await coordinator.dispose();
  });

  it("holds installation admission until the native operation fails", async () => {
    const { adapter, coordinator } = await readyHarness();
    const native = deferred<never>(); adapter.installPlan = native.promise;
    expect(coordinator.isInstalling()).toBe(false);
    await coordinator.restartAndInstall(); expect(coordinator.isInstalling()).toBe(true);
    native.reject(new Error("Native install failed")); await Promise.resolve(); await Promise.resolve();
    expect(coordinator.isInstalling()).toBe(false);
    await coordinator.dispose();
  });
  it("keeps release information through downloading, readiness and active-task deferral", async () => {
    const { adapter, coordinator, activity } = harness();
    const release = { published_at: "2026-10-29T00:00:00.000Z", notes: "Export improvements" };
    adapter.checkPlans.push(Promise.resolve({
      channel: "stable", generation: 1, state: "available", version: "0.2.0", release,
    }));
    expect(await coordinator.check()).toMatchObject({ state: "available", release });
    await coordinator.download();
    expect(coordinator.get()).toMatchObject({ state: "downloading", release });
    adapter.emit({ type: "downloaded", channel: "stable", generation: 1,
      version: "0.2.0", integrity: "verified", signature: "verified" });
    expect(coordinator.get()).toMatchObject({ state: "ready", release });
    activity.active = true;
    expect(await coordinator.restartAndInstall()).toMatchObject({ state: "deferred", release });
  });
  it("starts idle and makes check idempotent within one generation", async () => {
    const { adapter, coordinator } = harness();
    const check = deferred<AdapterUpdateObservation>();
    adapter.checkPlans.push(check.promise);
    const statuses: UpdateStatusV1[] = [];
    const dispose = coordinator.subscribe((status) => statuses.push(status));

    expect(coordinator.get()).toEqual({
      current_version: "0.1.0",
      schema_version: 1,
      state: "idle",
    });
    const first = coordinator.check();
    const second = coordinator.check();
    expect(adapter.checkCalls).toBe(1);
    expect(coordinator.get().state).toBe("checking");
    check.resolve({
      channel: "stable",
      generation: 1,
      state: "available",
      version: "0.2.0",
    });
    await expect(first).resolves.toMatchObject({ state: "available", version: "0.2.0" });
    await expect(second).resolves.toMatchObject({ state: "available", version: "0.2.0" });
    await coordinator.check();
    expect(adapter.checkCalls).toBe(1);
    expect(statuses.map(({ state }) => state)).toEqual(["checking", "available"]);
    dispose();
  });

  it("allows a new generation after not_available", async () => {
    const { adapter, coordinator } = harness();
    adapter.checkPlans.push(
      Promise.resolve({ generation: 1, state: "not_available" }),
      Promise.resolve({
        channel: "stable",
        generation: 2,
        state: "available",
        version: "0.2.0",
      }),
    );

    await expect(coordinator.check()).resolves.toMatchObject({ state: "not_available" });
    await expect(coordinator.check()).resolves.toMatchObject({ state: "available" });
    expect(adapter.checkCalls).toBe(2);
  });

  it("makes download idempotent and accepts only bound verified completion", async () => {
    const { adapter, coordinator } = harness();
    await coordinator.check();
    const download = deferred<void>();
    adapter.downloadPlan = download.promise;
    const first = coordinator.download();
    const second = coordinator.download();
    expect(adapter.downloadCalls).toEqual(["0.2.0"]);

    adapter.emit({
      generation: 1,
      percent: 37.5,
      type: "download-progress",
      version: "0.2.0",
    });
    expect(coordinator.get()).toMatchObject({ percent: 37.5, state: "downloading" });
    adapter.emit({
      channel: "stable",
      generation: 1,
      integrity: "verified",
      signature: "verified",
      type: "downloaded",
      version: "0.2.0",
    });
    download.resolve();
    await expect(first).resolves.toMatchObject({ state: "ready" });
    await expect(second).resolves.toMatchObject({ state: "ready" });
    await coordinator.download();
    expect(adapter.downloadCalls).toEqual(["0.2.0"]);
  });

  it("remains idempotent when adapter resolution precedes downloaded event", async () => {
    const { adapter, coordinator } = harness();
    await coordinator.check();

    await expect(coordinator.download()).resolves.toMatchObject({
      state: "downloading",
      version: "0.2.0",
    });
    await expect(coordinator.download()).resolves.toMatchObject({
      state: "downloading",
      version: "0.2.0",
    });
    expect(adapter.downloadCalls).toEqual(["0.2.0"]);

    adapter.emit({
      channel: "stable",
      generation: 1,
      integrity: "verified",
      signature: "verified",
      type: "downloaded",
      version: "0.2.0",
    });
    expect(coordinator.get().state).toBe("ready");
  });

  it.each([
    [{ integrity: "rejected", signature: "verified" }, "INTEGRITY"],
    [{ integrity: "verified", signature: "rejected" }, "SIGNATURE"],
  ] as const)("rejects unverified downloaded observations %#", async (verification, code) => {
    const { adapter, coordinator } = harness();
    await coordinator.check();
    const operation = coordinator.download();
    adapter.emit({
      channel: "stable",
      generation: 1,
      ...verification,
      type: "downloaded",
      version: "0.2.0",
    });
    await operation;
    expect(coordinator.get()).toMatchObject({ code, state: "error" });
  });

  it("rejects channel/version mismatches and illegal state transitions", async () => {
    const wrongChannel = harness();
    wrongChannel.adapter.checkPlans.push(Promise.resolve({
      channel: "rc",
      generation: 1,
      state: "available",
      version: "0.2.0-rc.1",
    }));
    await wrongChannel.coordinator.check();
    expect(wrongChannel.coordinator.get()).toMatchObject({ code: "CHANNEL", state: "error" });

    const illegal = harness();
    illegal.adapter.emit({
      channel: "stable",
      generation: 1,
      integrity: "verified",
      signature: "verified",
      type: "downloaded",
      version: "0.2.0",
    });
    expect(illegal.coordinator.get()).toMatchObject({ code: "STATE", state: "error" });
  });

  it("defers explicit install while workflows are active and installs once later", async () => {
    const { activity, adapter, coordinator } = await readyHarness();
    activity.active = true;
    await expect(coordinator.restartAndInstall()).resolves.toMatchObject({
      reason: "active_tasks",
      state: "deferred",
      version: "0.2.0",
    });
    expect(adapter.installCalls).toBe(0);

    activity.active = false;
    await expect(coordinator.restartAndInstall()).resolves.toMatchObject({
      state: "ready",
      version: "0.2.0",
    });
    await coordinator.restartAndInstall();
    expect(adapter.installCalls).toBe(1);
  });

  it("maps ActivityGate failures without exposing raw detail", async () => {
    const { activity, coordinator, privateLogs } = await readyHarness();
    activity.failure = new Error("/private/task-store secret");

    await expect(coordinator.restartAndInstall()).resolves.toMatchObject({
      code: "UNAVAILABLE",
      state: "error",
    });
    expect(JSON.stringify(coordinator.get())).not.toMatch(/private|secret/iu);
    expect(JSON.stringify(privateLogs)).toContain("/private/task-store");
  });

  it("rejects malformed duplicate downloaded events", async () => {
    const { adapter, coordinator } = await readyHarness();
    adapter.emit({
      artifact_path: "/private/update.zip",
      channel: "stable",
      generation: 1,
      integrity: "verified",
      signature: "verified",
      type: "downloaded",
      version: "0.2.0",
    } as AdapterUpdateEvent);

    expect(coordinator.get()).toMatchObject({ code: "STATE", state: "error" });
    expect(JSON.stringify(coordinator.get())).not.toContain("/private/update.zip");
  });

  it("maps adapter failures to closed states and keeps raw detail private", async () => {
    const { adapter, coordinator, privateLogs } = harness();
    adapter.checkPlans.push(Promise.reject(new UpdateAdapterFailure(
      "NETWORK",
      true,
      new Error("GET /private/feed?token=secret"),
    )));

    await expect(coordinator.check()).resolves.toEqual({
      code: "NETWORK",
      current_version: "0.1.0",
      retryable: true,
      schema_version: 1,
      state: "error",
    });
    expect(JSON.stringify(coordinator.get())).not.toMatch(/private|token|secret/iu);
    expect(JSON.stringify(privateLogs)).toContain("/private/feed");
  });

  it("ignores stale events and disposes adapter ownership once", async () => {
    const { adapter, coordinator } = harness();
    adapter.checkPlans.push(Promise.resolve({ generation: 2, state: "not_available" }));
    await coordinator.check();
    adapter.emit({
      generation: 1,
      percent: 50,
      type: "download-progress",
      version: "0.2.0",
    });
    expect(coordinator.get().state).toBe("not_available");

    await coordinator.dispose();
    await coordinator.dispose();
    expect(adapter.listeners.size).toBe(0);
    expect(adapter.disposeCalls).toBe(1);
    await expect(coordinator.check()).resolves.toMatchObject({
      code: "UNAVAILABLE",
      state: "error",
    });
  });

  it("contains synchronous adapter disposal failures", async () => {
    const { adapter, coordinator, privateLogs } = harness();
    adapter.dispose = (() => {
      throw new Error("/private/dispose secret");
    }) as never;

    await expect(coordinator.dispose()).resolves.toBeUndefined();
    await expect(coordinator.dispose()).resolves.toBeUndefined();
    expect(JSON.stringify(privateLogs)).toContain("/private/dispose");
  });
});

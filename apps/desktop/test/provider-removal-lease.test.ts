import type { ProviderRemovalReservationId } from "@onepix/contracts";
import type { ProviderProfileId } from "@onepix/model-ports";
import { createProfileFromTemplate, createProviderConfigSnapshot } from
  "@onepix/provider-adapters";
import { describe, expect, it } from "vitest";

import { withProviderRemovalLease } from
  "../src/main/provider-removal-lease.js";
import { ProviderRemovalReservationBarrier } from
  "../src/utility/provider/profile-references.js";

const PROFILE_ID =
  "provider_profile_01j00000000000000000000000" as ProviderProfileId;
const RESERVATION_ID =
  "provider_removal_01j00000000000000000000000" as
    ProviderRemovalReservationId;
const SNAPSHOT = createProviderConfigSnapshot({
  defaults: {},
  profiles: [createProfileFromTemplate({
    alias: "Production",
    profile_id: PROFILE_ID,
    template_id: "openai-compatible",
  })],
  revision: 1,
  agent_defaults: {},
  schema_version: 6,
});

class ManualTimer {
  readonly callbacks = new Map<number, () => void>();
  #sequence = 0;

  clearTimeout(handle: unknown): void {
    this.callbacks.delete(Number(handle));
  }

  setTimeout(callback: () => void): number {
    const handle = ++this.#sequence;
    this.callbacks.set(handle, callback);
    return handle;
  }

  fire(handle: number): void {
    const callback = this.callbacks.get(handle);
    this.callbacks.delete(handle);
    callback?.();
  }
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe("withProviderRemovalLease", () => {
  it("confirms and protects the exact lease before starting destructive work", async () => {
    const events: string[] = [];

    await expect(withProviderRemovalLease(
      {
        async protectRemovalReservation() {
          events.push("protect");
        },
        async releaseRemovalReservation() {
          events.push("release");
        },
        async renewRemovalReservation() {
          events.push("renew");
          throw new Error("lost before operation");
        },
      },
      RESERVATION_ID,
      async () => {
        events.push("operation");
      },
    )).rejects.toMatchObject({ name: "ProviderRemovalLeaseError" });

    expect(events).toEqual(["renew", "release"]);
  });

  it("does not start work when the protected heartbeat cannot be scheduled", async () => {
    const events: string[] = [];
    await expect(withProviderRemovalLease(
      {
        async protectRemovalReservation() {
          events.push("protect");
        },
        async releaseRemovalReservation() {
          events.push("release");
        },
        async renewRemovalReservation() {
          events.push("renew");
        },
      },
      RESERVATION_ID,
      async () => {
        events.push("operation");
      },
      {
        timer: {
          clearTimeout() {},
          setTimeout() {
            throw new Error("timer unavailable");
          },
        },
      },
    )).rejects.toMatchObject({ name: "ProviderRemovalLeaseError" });
    expect(events).toEqual(["renew", "protect", "release"]);
  });

  it("keeps a lost protected lease gated until cooperative work settles", async () => {
    const utilityTimer = new ManualTimer();
    const mainTimer = new ManualTimer();
    const operationSettled = Promise.withResolvers<void>();
    const events: string[] = [];
    const barrier = new ProviderRemovalReservationBarrier({
      nextReservationId: () => RESERVATION_ID,
      references: {
        hasCredentialReferences: async () => false,
        hasProfileReferences: async () => false,
      },
      reservationTimeoutMs: 3,
      timer: utilityTimer,
    });
    const reserved = await barrier.reserveProfile(PROFILE_ID, []);
    const protectedOperation = withProviderRemovalLease(
      {
        async protectRemovalReservation(reservationId) {
          barrier.protect(reservationId);
        },
        async releaseRemovalReservation(reservationId) {
          events.push("release");
          barrier.release(reservationId);
        },
        async renewRemovalReservation(reservationId) {
          barrier.renew(reservationId);
        },
      },
      reserved.reservation_id as ProviderRemovalReservationId,
      async (signal) => {
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
        expect(() => barrier.trackSnapshot(SNAPSHOT)).toThrowError(
          expect.objectContaining({ code: "PROVIDER_REMOVAL_RESERVED" }),
        );
        operationSettled.resolve();
      },
      {
        settleFailure: async () => {
          events.push("rollback");
          expect(() => barrier.trackSnapshot(SNAPSHOT)).toThrow();
          return "safe-to-release" as const;
        },
        renewalIntervalMs: 1,
        timer: mainTimer,
      },
    );

    await settle();
    const expiry = [...utilityTimer.callbacks.values()][0]!;
    expiry();
    mainTimer.fire([...mainTimer.callbacks.keys()][0]!);
    await operationSettled.promise;
    await expect(protectedOperation).rejects.toMatchObject({
      name: "ProviderRemovalLeaseError",
    });
    expect(events).toEqual(["rollback", "release"]);
    const release = barrier.trackSnapshot(SNAPSHOT);
    release();
  });

  it("keeps the protected fence when operation-failure settlement reports incoherent recovery", async () => {
    const timer = new ManualTimer();
    const events: string[] = [];
    const barrier = new ProviderRemovalReservationBarrier({
      nextReservationId: () => RESERVATION_ID,
      references: {
        hasCredentialReferences: async () => false,
        hasProfileReferences: async () => false,
      },
      reservationTimeoutMs: 3,
      timer,
    });
    const reserved = await barrier.reserveProfile(PROFILE_ID, []);

    await expect(withProviderRemovalLease(
      {
        async protectRemovalReservation(reservationId) {
          barrier.protect(reservationId);
        },
        async releaseRemovalReservation(reservationId) {
          events.push("release");
          barrier.release(reservationId);
        },
        async renewRemovalReservation(reservationId) {
          barrier.renew(reservationId);
        },
      },
      reserved.reservation_id as ProviderRemovalReservationId,
      async () => {
        throw new Error("protected operation failed");
      },
      {
        settleFailure: async () => {
          events.push("settle-unsafe");
          return "unsafe-to-release" as const;
        },
      },
    )).rejects.toThrow("protected operation failed");

    expect(events).toEqual(["settle-unsafe"]);
    expect(() => barrier.trackSnapshot(SNAPSHOT)).toThrowError(
      expect.objectContaining({ code: "PROVIDER_REMOVAL_RESERVED" }),
    );
  });

  it("keeps an over-TTL operation gated while Main renewals are live", async () => {
    const utilityTimer = new ManualTimer();
    const mainTimer = new ManualTimer();
    const barrier = new ProviderRemovalReservationBarrier({
      nextReservationId: () => RESERVATION_ID,
      references: {
        hasCredentialReferences: async () => false,
        hasProfileReferences: async () => false,
      },
      reservationTimeoutMs: 3,
      timer: utilityTimer,
    });
    const reserved = await barrier.reserveProfile(PROFILE_ID, []);
    const originalExpiry = utilityTimer.callbacks.get(1)!;
    const operation = Promise.withResolvers<void>();
    const protectedOperation = withProviderRemovalLease(
      {
        async protectRemovalReservation(reservationId) {
          barrier.protect(reservationId);
        },
        async releaseRemovalReservation(reservationId) {
          barrier.release(reservationId);
        },
        async renewRemovalReservation(reservationId) {
          barrier.renew(reservationId);
        },
      },
      reserved.reservation_id as ProviderRemovalReservationId,
      () => operation.promise,
      { renewalIntervalMs: 1, timer: mainTimer },
    );

    mainTimer.fire(1);
    await settle();
    originalExpiry();
    expect(() => barrier.trackSnapshot(SNAPSHOT)).toThrowError(
      expect.objectContaining({ code: "PROVIDER_REMOVAL_RESERVED" }),
    );
    const renewedExpiry = utilityTimer.callbacks.get(2)!;
    mainTimer.fire(2);
    await settle();
    renewedExpiry();
    expect(() => barrier.trackSnapshot(SNAPSHOT)).toThrowError(
      expect.objectContaining({ code: "PROVIDER_REMOVAL_RESERVED" }),
    );

    operation.resolve();
    await protectedOperation;
    const release = barrier.trackSnapshot(SNAPSHOT);
    release();
  });

  it("stops renewal and releases once after an operation failure", async () => {
    const timer = new ManualTimer();
    const events: string[] = [];
    const operation = Promise.withResolvers<void>();
    const renewal = Promise.withResolvers<void>();
    const protectedOperation = withProviderRemovalLease(
      {
        async protectRemovalReservation() {
          events.push("protect");
        },
        async releaseRemovalReservation() {
          events.push("release");
        },
        async renewRemovalReservation() {
          events.push("renew-start");
          await renewal.promise;
          events.push("renew-end");
        },
      },
      RESERVATION_ID,
      () => operation.promise,
      {
        renewalIntervalMs: 1,
        settleFailure: async () => {
          events.push("settle-safe");
          return "safe-to-release" as const;
        },
        timer,
      },
    );

    timer.fire(1);
    await Promise.resolve();
    operation.reject(new Error("rollback"));
    await Promise.resolve();
    expect(events).toEqual(["renew-start"]);
    renewal.resolve();
    await expect(protectedOperation).rejects.toThrow("rollback");
    expect(events).toEqual([
      "renew-start",
      "renew-end",
      "protect",
      "settle-safe",
      "release",
    ]);
    for (const handle of [...timer.callbacks.keys()]) timer.fire(handle);
    await settle();
    expect(events).toEqual([
      "renew-start",
      "renew-end",
      "protect",
      "settle-safe",
      "release",
    ]);
  });
});

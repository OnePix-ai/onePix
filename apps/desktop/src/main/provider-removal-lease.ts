import {
  providerRemovalReservationRenewIntervalMs,
  type ProviderRemovalReservationId,
} from "@onepix/contracts";

export interface ProviderRemovalLeaseControl {
  protectRemovalReservation(
    reservationId: ProviderRemovalReservationId,
  ): Promise<void>;
  releaseRemovalReservation(
    reservationId: ProviderRemovalReservationId,
  ): Promise<void>;
  renewRemovalReservation(
    reservationId: ProviderRemovalReservationId,
  ): Promise<void>;
}

export interface ProviderRemovalLeaseTimer {
  clearTimeout(handle: unknown): void;
  setTimeout(callback: () => void, delayMs: number): unknown;
}

export interface ProviderRemovalLeaseOptions {
  readonly renewalIntervalMs?: number;
  readonly settleFailure?: () => Promise<ProviderRemovalLeaseFailureDisposition>;
  readonly timer?: ProviderRemovalLeaseTimer;
}

export type ProviderRemovalLeaseFailureDisposition =
  | "safe-to-release"
  | "unsafe-to-release";

const DEFAULT_TIMER: ProviderRemovalLeaseTimer = {
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
};

export class ProviderRemovalLeaseError extends Error {
  constructor() {
    super("Provider removal lease failed");
    this.name = "ProviderRemovalLeaseError";
  }
}

export async function withProviderRemovalLease<Value>(
  control: ProviderRemovalLeaseControl,
  reservationId: ProviderRemovalReservationId,
  operation: (signal: AbortSignal) => Promise<Value>,
  options: ProviderRemovalLeaseOptions = {},
): Promise<Value> {
  const renewalIntervalMs = options.renewalIntervalMs ??
    providerRemovalReservationRenewIntervalMs;
  if (!Number.isSafeInteger(renewalIntervalMs) || renewalIntervalMs <= 0) {
    throw new TypeError("Provider removal renewal interval is invalid");
  }
  const timer = options.timer ?? DEFAULT_TIMER;
  const controller = new AbortController();
  let active = true;
  let renewalFailed = false;
  let scheduled: unknown;
  let renewal: Promise<void> | undefined;
  let releaseReservation = true;

  const schedule = (): void => {
    if (!active || renewalFailed) return;
    try {
      scheduled = timer.setTimeout(() => {
        scheduled = undefined;
        if (!active || renewalFailed) return;
        const current = Promise.resolve().then(() =>
          control.renewRemovalReservation(reservationId)
        ).catch(() => {
          renewalFailed = true;
          controller.abort();
        }).then(() => {
          if (renewal === current) renewal = undefined;
          if (active && !renewalFailed) schedule();
        });
        renewal = current;
      }, renewalIntervalMs);
    } catch {
      renewalFailed = true;
    }
  };

  try {
    try {
      await control.renewRemovalReservation(reservationId);
      await control.protectRemovalReservation(reservationId);
    } catch {
      throw new ProviderRemovalLeaseError();
    }
    schedule();
    if (renewalFailed) {
      controller.abort();
      throw new ProviderRemovalLeaseError();
    }
    let result: Value | undefined;
    let operationFailed = false;
    let operationFailure: unknown;
    try {
      result = await operation(controller.signal);
    } catch (error) {
      operationFailed = true;
      operationFailure = error;
    }
    active = false;
    if (scheduled !== undefined) {
      try {
        timer.clearTimeout(scheduled);
      } catch {
        // The inactive flag makes a queued heartbeat harmless.
      }
      scheduled = undefined;
    }
    await renewal?.catch(() => undefined);
    if (renewalFailed || operationFailed) {
      controller.abort();
      releaseReservation = false;
      try {
        releaseReservation = await options.settleFailure?.() ===
          "safe-to-release";
      } catch {
        // Unknown recovery status remains fail-closed for the owner lifetime.
      }
      if (renewalFailed) throw new ProviderRemovalLeaseError();
      throw operationFailure;
    }
    return result as Value;
  } finally {
    active = false;
    if (scheduled !== undefined) {
      try {
        timer.clearTimeout(scheduled);
      } catch {
        // The inactive flag makes a queued heartbeat harmless.
      }
      scheduled = undefined;
    }
    await renewal?.catch(() => undefined);
    if (releaseReservation) {
      await control.releaseRemovalReservation(reservationId).catch(() => undefined);
    }
  }
}

import { ProviderOperationError, type ProviderProfileId, type ProviderSnapshotId } from "@onepix/model-ports";
import { AsyncResource } from "node:async_hooks";

import { createProviderFailure } from "./failure.js";

export interface ProviderSemaphoreClock {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface ProviderPermitRequest {
  readonly deadline_at_ms: number;
  readonly signal: AbortSignal;
}

export type ProviderConcurrencyKey = `${ProviderSnapshotId}:${ProviderProfileId}:${string}`;

interface Waiter {
  readonly operation: () => Promise<unknown>;
  readonly request: ProviderPermitRequest;
  readonly reject: (reason: unknown) => void;
  readonly resolve: (value: unknown) => void;
  abortListener: (() => void) | undefined;
  settled: boolean;
  timer: WaiterTimer | undefined;
}

interface WaiterTimer {
  armed: boolean;
  handle: unknown;
}

const CORE_FAILURE_CONTEXT = {
  adapter: { id: "provider-core", version: "1.0.0" },
  correlation_id: "correlation_00000000000000000000000000",
  provider_id: "provider-core",
} as const;

export class FairProviderSemaphore {
  readonly #clock: ProviderSemaphoreClock;
  readonly #limit: number;
  readonly #waiters: Waiter[] = [];
  #active = 0;

  constructor(limit: number, clock: ProviderSemaphoreClock) {
    if (!isValidLimit(limit)) throw concurrencyError("CONFIG_INVALID");
    this.#limit = limit;
    this.#clock = clock;
  }

  get active(): number {
    return this.#active;
  }

  get limit(): number {
    return this.#limit;
  }

  get queued(): number {
    return this.#waiters.length;
  }

  run<T>(request: ProviderPermitRequest, operation: () => Promise<T>): Promise<T> {
    const stopped = stoppedError(request, this.#clock);
    if (stopped !== undefined) return Promise.reject(stopped);

    return new Promise<T>((resolve, reject) => {
      const waiter: Waiter = {
        // Draining happens in the preceding caller's continuation. Preserve the
        // enqueuing caller's trusted request context across that boundary.
        operation: AsyncResource.bind(operation) as () => Promise<unknown>,
        reject,
        request,
        resolve: (value) => { resolve(value as T); },
        abortListener: undefined,
        settled: false,
        timer: undefined,
      };

      if (this.#active < this.#limit && this.#waiters.length === 0) {
        this.#start(waiter);
        return;
      }

      this.#waiters.push(waiter);
      waiter.abortListener = () => { this.#rejectWaiter(waiter, cancelledError()); };
      request.signal.addEventListener("abort", waiter.abortListener, { once: true });
      this.#armDeadline(waiter);

      const stoppedWhileQueued = stoppedError(request, this.#clock);
      if (stoppedWhileQueued !== undefined) this.#rejectWaiter(waiter, stoppedWhileQueued);
    });
  }

  #armDeadline(waiter: Waiter): void {
    if (waiter.settled) return;
    const delayMs = waiter.request.deadline_at_ms - this.#clock.now();
    if (delayMs <= 0) {
      this.#rejectWaiter(waiter, timeoutError());
      return;
    }

    const timer: WaiterTimer = { armed: true, handle: undefined };
    waiter.timer = timer;
    timer.handle = this.#clock.setTimeout(() => {
      if (waiter.settled || waiter.timer !== timer || !timer.armed) return;
      this.#clearTimer(waiter, timer);
      const stopped = stoppedError(waiter.request, this.#clock);
      if (stopped === undefined) this.#armDeadline(waiter);
      else this.#rejectWaiter(waiter, stopped);
    }, delayMs);
  }

  #cleanupWaiter(waiter: Waiter): void {
    if (waiter.abortListener !== undefined) {
      waiter.request.signal.removeEventListener("abort", waiter.abortListener);
      waiter.abortListener = undefined;
    }
    if (waiter.timer !== undefined) this.#clearTimer(waiter, waiter.timer);
    const index = this.#waiters.indexOf(waiter);
    if (index !== -1) this.#waiters.splice(index, 1);
  }

  #drain(): void {
    while (this.#active < this.#limit && this.#waiters.length > 0) {
      const waiter = this.#waiters.shift();
      if (waiter === undefined || waiter.settled) continue;

      const stopped = stoppedError(waiter.request, this.#clock);
      if (stopped !== undefined) {
        this.#rejectWaiter(waiter, stopped);
        continue;
      }
      this.#start(waiter);
    }
  }

  #clearTimer(waiter: Waiter, timer: WaiterTimer): void {
    if (!timer.armed) return;
    timer.armed = false;
    this.#clock.clearTimeout(timer.handle);
    if (waiter.timer === timer) waiter.timer = undefined;
  }

  #rejectWaiter(waiter: Waiter, reason: unknown): void {
    if (waiter.settled) return;
    waiter.settled = true;
    this.#cleanupWaiter(waiter);
    waiter.reject(reason);
  }

  #start(waiter: Waiter): void {
    if (waiter.settled) return;
    waiter.settled = true;
    this.#cleanupWaiter(waiter);
    this.#active += 1;

    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.#active -= 1;
      this.#drain();
    };

    try {
      waiter.operation().then(
        (value) => { release(); waiter.resolve(value); },
        (reason) => { release(); waiter.reject(reason); },
      );
    } catch (reason) {
      release();
      waiter.reject(reason);
    }
  }
}

export class ProviderConcurrencyRegistry {
  readonly #clock: ProviderSemaphoreClock;
  readonly #semaphores = new Map<ProviderConcurrencyKey, FairProviderSemaphore>();

  constructor(clock: ProviderSemaphoreClock) {
    this.#clock = clock;
  }

  run<T>(
    key: ProviderConcurrencyKey,
    limit: number,
    request: ProviderPermitRequest,
    operation: () => Promise<T>,
  ): Promise<T> {
    const existing = this.#semaphores.get(key);
    if (existing !== undefined) {
      if (existing.limit !== limit) return Promise.reject(concurrencyError("CONFIG_INVALID"));
      return existing.run(request, operation);
    }

    let semaphore: FairProviderSemaphore;
    try {
      semaphore = new FairProviderSemaphore(limit, this.#clock);
    } catch (error) {
      return Promise.reject(error);
    }
    this.#semaphores.set(key, semaphore);
    return semaphore.run(request, operation);
  }
}

function isValidLimit(limit: number): boolean {
  return Number.isSafeInteger(limit) && limit > 0;
}

function stoppedError(
  request: ProviderPermitRequest,
  clock: Pick<ProviderSemaphoreClock, "now">,
): ProviderOperationError | undefined {
  if (request.signal.aborted) return cancelledError();
  return clock.now() >= request.deadline_at_ms ? timeoutError() : undefined;
}

function cancelledError(): ProviderOperationError {
  return concurrencyError("CANCELLED");
}

function timeoutError(): ProviderOperationError {
  return concurrencyError("TIMEOUT");
}

function concurrencyError(code: "CANCELLED" | "CONFIG_INVALID" | "TIMEOUT"): ProviderOperationError {
  return new ProviderOperationError(createProviderFailure({
    ...CORE_FAILURE_CONTEXT,
    code,
    detail: "Provider concurrency control failed",
    phase: code === "CANCELLED" ? "cancel" : "connect",
    retryable: code === "TIMEOUT",
  }));
}

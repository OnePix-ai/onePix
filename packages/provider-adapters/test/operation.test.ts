import { describe, expect, it } from "vitest";

import {
  createProviderFailure,
  executeProviderOperation,
} from "@onepix/provider-adapters";
import {
  ProviderOperationError,
  type ProviderFailureCode,
} from "@onepix/model-ports";

const POLICY = {
  deadline_at_ms: 10_000,
  initial_delay_ms: 100,
  max_attempts: 4,
  max_delay_ms: 250,
} as const;

const CONTEXT = {
  adapter: { id: "openai-text", version: "1.0.0" },
  correlation_id: "correlation_0123456789abcdefghijklmnop",
  phase: "submit" as const,
  provider_id: "openai",
};

function providerError(
  code: ProviderFailureCode,
  retryable: boolean,
  retry_after_ms?: number,
): ProviderOperationError {
  return new ProviderOperationError(createProviderFailure({
    ...CONTEXT,
    code,
    detail: "The provider operation could not complete",
    retryable,
    ...(retry_after_ms === undefined ? {} : { retry_after_ms }),
  }));
}

function fixedClock(now = 0): { now(): number } {
  return { now: () => now };
}

function mutableClock(now = 0): { now(): number; set(now: number): void } {
  let current = now;
  return {
    now: () => current,
    set: (value) => { current = value; },
  };
}

function deferred<T>(): {
  promise: Promise<T>;
  reject(reason: unknown): void;
  resolve(value: T): void;
} {
  let reject!: (reason: unknown) => void;
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

function recordingSleeper(): {
  delays: number[];
  sleep(delayMs: number, _signal: AbortSignal): Promise<void>;
} {
  const delays: number[] = [];
  return {
    delays,
    sleep: async (delayMs) => { delays.push(delayMs); },
  };
}

describe("provider operation retry", () => {
  it("retries retryable read failures with one-based attempts", async () => {
    const attempts: number[] = [];
    const sleeper = recordingSleeper();

    const result = await executeProviderOperation({
      clock: fixedClock(),
      operation: async (attempt) => {
        attempts.push(attempt);
        if (attempt === 1) throw providerError("NETWORK_UNAVAILABLE", true);
        return "ok";
      },
      policy: POLICY,
      semantics: "read",
      signal: new AbortController().signal,
      sleeper,
    });

    expect(result).toBe("ok");
    expect(attempts).toEqual([1, 2]);
    expect(sleeper.delays).toEqual([100]);
  });

  it("retries idempotent submissions but not non-idempotent submissions", async () => {
    const idempotentAttempts: number[] = [];
    const nonIdempotentAttempts: number[] = [];
    const sleeper = recordingSleeper();

    await expect(executeProviderOperation({
      clock: fixedClock(),
      operation: async (attempt) => {
        idempotentAttempts.push(attempt);
        if (attempt === 1) throw providerError("RATE_LIMITED", true);
        return "idempotent-ok";
      },
      policy: POLICY,
      semantics: "idempotent-submit",
      signal: new AbortController().signal,
      sleeper,
    })).resolves.toBe("idempotent-ok");

    await expect(executeProviderOperation({
      clock: fixedClock(),
      operation: async (attempt) => {
        nonIdempotentAttempts.push(attempt);
        throw providerError("RATE_LIMITED", true);
      },
      policy: POLICY,
      semantics: "non-idempotent-submit",
      signal: new AbortController().signal,
      sleeper: recordingSleeper(),
    })).rejects.toMatchObject({ failure: { code: "RATE_LIMITED" } });

    expect(idempotentAttempts).toEqual([1, 2]);
    expect(nonIdempotentAttempts).toEqual([1]);
  });

  it("does not retry an ambiguous non-idempotent submit", async () => {
    const attempts: number[] = [];
    const sleeper = recordingSleeper();

    await expect(executeProviderOperation({
      clock: fixedClock(),
      operation: async (attempt) => {
        attempts.push(attempt);
        throw providerError("SUBMISSION_UNKNOWN", true);
      },
      policy: POLICY,
      semantics: "non-idempotent-submit",
      signal: new AbortController().signal,
      sleeper,
    })).rejects.toMatchObject({
      failure: { code: "SUBMISSION_UNKNOWN", retryable: false },
    });

    expect(attempts).toEqual([1]);
    expect(sleeper.delays).toEqual([]);
  });

  it("bounds attempts and clamps exponential backoff", async () => {
    const attempts: number[] = [];
    const sleeper = recordingSleeper();

    await expect(executeProviderOperation({
      clock: fixedClock(),
      operation: async (attempt) => {
        attempts.push(attempt);
        throw providerError("RATE_LIMITED", true);
      },
      policy: POLICY,
      semantics: "read",
      signal: new AbortController().signal,
      sleeper,
    })).rejects.toMatchObject({ failure: { code: "RATE_LIMITED" } });

    expect(attempts).toEqual([1, 2, 3, 4]);
    expect(sleeper.delays).toEqual([100, 200, 250]);
  });

  it("uses Retry-After when it exceeds the exponential delay", async () => {
    const sleeper = recordingSleeper();

    await expect(executeProviderOperation({
      clock: fixedClock(),
      operation: async (attempt) => {
        if (attempt === 1) throw providerError("RATE_LIMITED", true, 225);
        return "ok";
      },
      policy: POLICY,
      semantics: "read",
      signal: new AbortController().signal,
      sleeper,
    })).resolves.toBe("ok");

    expect(sleeper.delays).toEqual([225]);
  });

  it("caps Retry-After by the remaining deadline", async () => {
    const sleeper = recordingSleeper();

    await expect(executeProviderOperation({
      clock: fixedClock(),
      operation: async (attempt) => {
        if (attempt === 1) throw providerError("RATE_LIMITED", true, 60_000);
        return "ok";
      },
      policy: { ...POLICY, deadline_at_ms: 1_500 },
      semantics: "read",
      signal: new AbortController().signal,
      sleeper,
    })).rejects.toMatchObject({ failure: { code: "TIMEOUT" } });

    expect(sleeper.delays).toEqual([]);
  });

  it("stops before an operation when already cancelled", async () => {
    const controller = new AbortController();
    const attempts: number[] = [];
    controller.abort();

    await expect(executeProviderOperation({
      clock: fixedClock(),
      operation: async (attempt) => { attempts.push(attempt); return "ok"; },
      policy: POLICY,
      semantics: "read",
      signal: controller.signal,
      sleeper: recordingSleeper(),
    })).rejects.toMatchObject({ failure: { code: "CANCELLED" } });

    expect(attempts).toEqual([]);
  });

  it("stops during backoff when cancellation arrives", async () => {
    const controller = new AbortController();
    const attempts: number[] = [];
    const delays: number[] = [];

    await expect(executeProviderOperation({
      clock: fixedClock(),
      operation: async (attempt) => {
        attempts.push(attempt);
        throw providerError("NETWORK_UNAVAILABLE", true);
      },
      policy: POLICY,
      semantics: "read",
      signal: controller.signal,
      sleeper: {
        sleep: async (delayMs) => {
          delays.push(delayMs);
          controller.abort();
        },
      },
    })).rejects.toMatchObject({ failure: { code: "CANCELLED" } });

    expect(attempts).toEqual([1]);
    expect(delays).toEqual([100]);
  });

  it("stops before an operation when the deadline has elapsed", async () => {
    const attempts: number[] = [];

    await expect(executeProviderOperation({
      clock: fixedClock(1_500),
      operation: async (attempt) => { attempts.push(attempt); return "ok"; },
      policy: { ...POLICY, deadline_at_ms: 1_500 },
      semantics: "read",
      signal: new AbortController().signal,
      sleeper: recordingSleeper(),
    })).rejects.toMatchObject({ failure: { code: "TIMEOUT" } });

    expect(attempts).toEqual([]);
  });

  it.each(["resolve", "reject"] as const)(
    "returns cancellation when an in-flight operation %ss after cancellation",
    async (settle) => {
      const controller = new AbortController();
      const inFlight = deferred<string>();
      let started = false;
      const result = executeProviderOperation({
        clock: fixedClock(),
        operation: () => {
          started = true;
          return inFlight.promise;
        },
        policy: POLICY,
        semantics: "read",
        signal: controller.signal,
        sleeper: recordingSleeper(),
      });

      expect(started).toBe(true);
      controller.abort();
      if (settle === "resolve") inFlight.resolve("ok");
      else inFlight.reject(providerError("AUTHENTICATION_FAILED", false));

      await expect(result).rejects.toMatchObject({ failure: { code: "CANCELLED" } });
    },
  );

  it.each(["resolve", "reject"] as const)(
    "returns timeout when an in-flight operation %ss after its deadline",
    async (settle) => {
      const clock = mutableClock();
      const inFlight = deferred<string>();
      let started = false;
      const result = executeProviderOperation({
        clock,
        operation: () => {
          started = true;
          return inFlight.promise;
        },
        policy: POLICY,
        semantics: "read",
        signal: new AbortController().signal,
        sleeper: recordingSleeper(),
      });

      expect(started).toBe(true);
      clock.set(POLICY.deadline_at_ms);
      if (settle === "resolve") inFlight.resolve("ok");
      else inFlight.reject(providerError("AUTHENTICATION_FAILED", false));

      await expect(result).rejects.toMatchObject({ failure: { code: "TIMEOUT" } });
    },
  );
});

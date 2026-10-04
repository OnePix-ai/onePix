import { ProviderOperationError, type ProviderFailure } from "@onepix/model-ports";

import {
  createProviderFailure,
  normalizeProviderThrown,
  type ProviderFailureContext,
} from "./failure.js";

export type ProviderOperationSemantics =
  | "read"
  | "idempotent-submit"
  | "non-idempotent-submit";

export interface ProviderRetryPolicy {
  readonly deadline_at_ms: number;
  readonly initial_delay_ms: number;
  readonly max_attempts: number;
  readonly max_delay_ms: number;
}

export interface ProviderOperationRequest<T> {
  readonly clock: { now(): number };
  readonly operation: (attempt: number) => Promise<T>;
  readonly policy: ProviderRetryPolicy;
  readonly semantics: ProviderOperationSemantics;
  readonly signal: AbortSignal;
  readonly sleeper: {
    sleep(delayMs: number, signal: AbortSignal): Promise<void>;
  };
}

const CORE_FAILURE_CONTEXT: ProviderFailureContext = {
  adapter: { id: "provider-core", version: "1.0.0" },
  correlation_id: "correlation_00000000000000000000000000",
  phase: "connect",
  provider_id: "provider-core",
};

export async function executeProviderOperation<T>(
  request: ProviderOperationRequest<T>,
): Promise<T> {
  const maxAttempts = validMaxAttempts(request.policy.max_attempts);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    throwIfStopped(request);

    let result: T;
    try {
      result = await request.operation(attempt);
    } catch (value) {
      throwIfStopped(request);
      const error = normalizeProviderThrown(value, CORE_FAILURE_CONTEXT);
      if (attempt === maxAttempts || !mayRetry(error.failure, request.semantics)) {
        throw error;
      }

      const delayMs = retryDelayMs(error.failure, request.policy, attempt);
      throwIfSleepExceedsDeadline(request, delayMs);

      try {
        await request.sleeper.sleep(delayMs, request.signal);
      } catch (sleepError) {
        throwIfStopped(request);
        throw normalizeProviderThrown(sleepError, CORE_FAILURE_CONTEXT);
      }
      continue;
    }

    throwIfStopped(request);
    return result;
  }

  throw timeoutError();
}

function validMaxAttempts(value: number): number {
  return Number.isSafeInteger(value) && value > 0 ? value : 1;
}

function mayRetry(failure: ProviderFailure, semantics: ProviderOperationSemantics): boolean {
  return failure.retryable && semantics !== "non-idempotent-submit";
}

function retryDelayMs(
  failure: ProviderFailure,
  policy: ProviderRetryPolicy,
  attempt: number,
): number {
  const initialDelayMs = Math.max(0, policy.initial_delay_ms);
  const maxDelayMs = Math.max(0, policy.max_delay_ms);
  const exponentialDelayMs = Math.min(maxDelayMs, initialDelayMs * 2 ** (attempt - 1));
  return failure.retry_after_ms === undefined
    ? exponentialDelayMs
    : Math.max(exponentialDelayMs, failure.retry_after_ms);
}

function throwIfStopped(request: ProviderOperationRequest<unknown>): void {
  if (request.signal.aborted) throw cancelledError();
  if (request.clock.now() >= request.policy.deadline_at_ms) throw timeoutError();
}

function throwIfSleepExceedsDeadline(
  request: ProviderOperationRequest<unknown>,
  delayMs: number,
): void {
  if (request.signal.aborted) throw cancelledError();
  if (delayMs >= request.policy.deadline_at_ms - request.clock.now()) throw timeoutError();
}

function cancelledError(): ProviderOperationError {
  return operationError("CANCELLED", "cancel");
}

function timeoutError(): ProviderOperationError {
  return operationError("TIMEOUT", "connect");
}

function operationError(
  code: "CANCELLED" | "TIMEOUT",
  phase: "cancel" | "connect",
): ProviderOperationError {
  return new ProviderOperationError(createProviderFailure({
    ...CORE_FAILURE_CONTEXT,
    code,
    detail: "Provider operation failed",
    phase,
    retryable: code === "TIMEOUT",
  }));
}

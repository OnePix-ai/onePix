import {
  ProviderOperationError,
  type ProviderFailure,
  type ProviderFailureCode,
  type ProviderFailurePhase,
} from "@onepix/model-ports";

import { createProviderFailure } from "../core/failure.js";
import { executeProviderOperation } from "../core/operation.js";
import { createDirectMediaTaskRecovery, directMediaTaskIdentityKey } from "./task-bindings.js";
import type {
  AsyncDirectMediaAcceptedTask,
  AsyncDirectMediaPollResult,
  AsyncDirectMediaRequest,
} from "./contracts.js";
import type {
  DirectMediaTaskBindingState,
  DirectMediaTaskRecovery,
} from "./task-bindings.js";
import type { DirectMediaMaterializedResult } from "./materialization.js";

export async function executeAsyncDirectMedia<Result>(
  request: AsyncDirectMediaRequest<Result>,
  signal: AbortSignal,
): Promise<DirectMediaMaterializedResult> {
  if (request.local_cancel_only && request.execution.kind === "new" && (
    request.execution.reservation_input?.protocol.supports_cancel !== false ||
    request.protocol.cancel !== undefined
  )) throw failure(request, "CONFIG_INVALID", "configure", false);
  if (signal.aborted) throw failure(request, "CANCELLED", "cancel", false);
  const recovery = await resolveRecovery(request, signal);

  if (recovery.state === "completed") {
    if (!recovery.output) throw failure(request, "OUTPUT_INVALID", "download", false);
    return recovery.output;
  }

  if (recovery.state === "detached") throw failure(request, "CANCELLED", "cancel", false);
  const polling = recovery.state === "submitted"
    ? await request.store.transition({
      expected_state: "submitted",
      identity: recovery.identity,
      next_state: "polling",
    })
    : recovery;
  if (signal.aborted) await cancelOwnedOrDetach(request, polling);

  for (;;) {
    if (signal.aborted) await cancelOwnedOrDetach(request, polling);

    let status: AsyncDirectMediaPollResult<Result>;
    try {
      status = await poll(request, polling, signal);
    } catch (value) {
      if (signal.aborted) return detachAndThrowCancelled(request, polling);
      if (request.preserve_accepted_observation_failures) throw new ProviderOperationError(asFailure(request, value, "poll"));
      return throwPollFailure(request, polling, asFailure(request, value, "poll"));
    }

    if (status.kind === "pending") {
      if (signal.aborted) await cancelOrDetach(request, polling, status.status);
      try {
        await waitForPendingPoll(request, signal);
      } catch (value) {
        if (signal.aborted) return cancelOrDetach(request, polling, status.status);
        throw new ProviderOperationError(asFailure(request, value, "poll"));
      }
      continue;
    }
    if (status.kind === "failed") {
      return throwPollFailure(request, polling, status.failure);
    }
    return completeOutput(request, polling, status.result, signal);
  }
}

async function resolveRecovery<Result>(
  request: AsyncDirectMediaRequest<Result>,
  signal: AbortSignal,
): Promise<DirectMediaTaskRecovery> {
  if (request.execution.kind === "recovery") {
    const persisted = await request.store.require(request.execution.recovery.identity);
    if (
      !sameIdentity(persisted, request.execution.recovery) ||
      persisted.request_digest !== request.execution.recovery.request_digest ||
      !matchesExpectedOperation(request.execution.recovery, persisted)
    ) {
      throw failure(request, "CANCEL_UNSAFE", "cancel", false);
    }
    return persisted;
  }

  await request.store.assertCanBind?.();
  const reservation = request.store.reserveSubmission ? await request.store.reserveSubmission(
    request.execution.reservation_input ?? (() => { throw failure(request,"CONFIG_INVALID","configure",false); })(),
  ) : undefined;
  if (reservation && !request.store.acceptSubmission) throw failure(request,"CONFIG_INVALID","configure",false);
  let accepted: AsyncDirectMediaAcceptedTask;
  let observedAcceptance: AsyncDirectMediaAcceptedTask | undefined;
  let submissionStarted = false;
  try {
    accepted = await executeProviderOperation({
      clock: request.retry.clock,
      operation: async () => {
        submissionStarted = true;
        const observed = await request.protocol.submit(signal);
        observedAcceptance = observed;
        return observed;
      },
      policy: request.retry.policy,
      semantics: "non-idempotent-submit",
      signal,
      sleeper: request.retry.sleeper,
    });
  } catch (value) {
    if (observedAcceptance !== undefined) {
      // The real accepted identity was observed before the operation wrapper's
      // post-callback stop check. Persist it before handling that stop.
      accepted = observedAcceptance;
    } else if (!submissionStarted) {
      // The provider callback never ran: this is provably unsent, including a
      // stop that arrived while the local capacity reservation was persisted.
      if (reservation) await request.store.releaseSubmission?.(reservation);
      if (signal.aborted) throw failure(request, "CANCELLED", "cancel", false);
      throw new ProviderOperationError(asFailure(request,value,"submit"));
    } else {
      const submissionFailure = asFailure(request, value, "submit");
      if (!signal.aborted && isDefinitePreAcceptanceFailure(submissionFailure)) {
        if (reservation) await request.store.releaseSubmission?.(reservation);
        throw new ProviderOperationError(submissionFailure);
      }
      accepted = await reconcileOrThrow(request, signal);
    }
  }

  let bindInput;
  try {
    bindInput = request.execution.bind_input(accepted);
  } catch {
    throw failure(request, "SUBMISSION_UNKNOWN", "submit", false);
  }
  if (bindInput.external_task_ref !== accepted.external_task_ref) {
    throw failure(request, "SUBMISSION_UNKNOWN", "submit", false);
  }

  try {
    const expected = createDirectMediaTaskRecovery(bindInput);
    const recovery = reservation ? await request.store.acceptSubmission!(reservation,bindInput) : await request.store.bind(bindInput);
    if (
      !sameIdentity(recovery, expected) ||
      recovery.request_digest !== expected.request_digest ||
      recovery.credential_ref !== expected.credential_ref ||
      recovery.profile.digest !== expected.profile.digest ||
      recovery.model.digest !== expected.model.digest ||
      !matchesExpectedOperation(bindInput, recovery)
    ) {
      throw new Error("Unexpected persisted task binding");
    }
    return recovery;
  } catch {
    throw failure(request, "SUBMISSION_UNKNOWN", "submit", false);
  }
}

async function reconcileOrThrow<Result>(
  request: AsyncDirectMediaRequest<Result>,
  signal: AbortSignal,
): Promise<AsyncDirectMediaAcceptedTask> {
  if (request.protocol.reconcile === undefined) {
    throw failure(request, "SUBMISSION_UNKNOWN", "submit", false);
  }
  try {
    const accepted = await request.protocol.reconcile(
      signal.aborted ? new AbortController().signal : signal,
    );
    if (accepted !== "unknown") return accepted;
  } catch {
    // Reconciliation is the one exact safe alternative to re-submission.
  }
  throw failure(request, "SUBMISSION_UNKNOWN", "submit", false);
}

async function poll<Result>(
  request: AsyncDirectMediaRequest<Result>,
  recovery: DirectMediaTaskRecovery,
  signal: AbortSignal,
): Promise<AsyncDirectMediaPollResult<Result>> {
  const operationSignal = new AbortController().signal;
  return executeProviderOperation({
    clock: request.retry.clock,
    operation: async () => request.protocol.poll(
      recovery.identity.external_task_ref,
      signal,
    ),
    policy: request.retry.policy,
    semantics: "read",
    signal: operationSignal,
    sleeper: {
      sleep: async (delayMs) => {
        try {
          await request.retry.sleeper.sleep(delayMs, signal);
        } catch {
          throw failure(request, "CANCELLED", "cancel", false);
        }
      },
    },
  });
}

async function completeOutput<Result>(
  request: AsyncDirectMediaRequest<Result>,
  recovery: DirectMediaTaskRecovery,
  result: Result,
  signal: AbortSignal,
): Promise<DirectMediaMaterializedResult> {
  if (signal.aborted) await detachAndThrowCancelled(request, recovery);

  let materialized: DirectMediaMaterializedResult;
  try {
    materialized = await request.materialize(result, recovery, signal);
  } catch (value) {
    const materializationFailure = asFailure(request, value, "download");
    // Only the local transfer after an observed cloud success is recoverable
    // here. A poll failure, cancellation or rejected output is not evidence.
    if (
      !signal.aborted && request.store.markDownloadFailed &&
      value instanceof ProviderOperationError && materializationFailure.phase === "download" &&
      (materializationFailure.code === "DOWNLOAD_FAILED" ||
        materializationFailure.retryable &&
        ["TIMEOUT", "NETWORK_UNAVAILABLE", "UPSTREAM_UNAVAILABLE"].includes(materializationFailure.code))
    ) {
      await request.store.markDownloadFailed(recovery);
      throw new ProviderOperationError(materializationFailure);
    }
    if (request.preserve_accepted_observation_failures) {
      if (signal.aborted) throw failure(request, "CANCELLED", "cancel", false);
      throw new ProviderOperationError(materializationFailure);
    }
    if (materializationFailure.retryable) throw new ProviderOperationError(materializationFailure);
    return completeFailureAndThrow(request, recovery, materializationFailure);
  }
  if (!isTaskOwnedMaterialization(materialized, recovery)) {
    return completeFailureAndThrow(request, recovery, failureValue(request, "OUTPUT_INVALID", "download", false));
  }

  await request.store.complete({
    expected_state: "polling",
    identity: recovery.identity,
    observation: { artifact: materialized.artifact, kind: "output" },
    output: materialized,
  });
  return materialized;
}

async function waitForPendingPoll<Result>(
  request: AsyncDirectMediaRequest<Result>,
  signal: AbortSignal,
): Promise<void> {
  const intervalMs = pendingPollInterval(request);
  const remainingMs = request.retry.policy.deadline_at_ms - request.retry.clock.now();
  if (remainingMs <= 0 || intervalMs >= remainingMs) {
    throw failure(request, "TIMEOUT", "poll", true);
  }
  await request.retry.sleeper.sleep(intervalMs, signal);
  if (signal.aborted) throw failure(request, "CANCELLED", "cancel", false);
  if (request.retry.clock.now() >= request.retry.policy.deadline_at_ms) {
    throw failure(request, "TIMEOUT", "poll", true);
  }
}

function pendingPollInterval<Result>(request: AsyncDirectMediaRequest<Result>): number {
  const value = request.poll_interval_ms;
  const maxDelayMs = request.retry.policy.max_delay_ms;
  if (
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    !Number.isSafeInteger(maxDelayMs) ||
    maxDelayMs <= 0
  ) {
    throw failure(request, "CONFIG_INVALID", "configure", false);
  }
  return Math.min(value, maxDelayMs);
}

function throwPollFailure<Result>(
  request: AsyncDirectMediaRequest<Result>,
  recovery: DirectMediaTaskRecovery,
  providerFailure: ProviderFailure,
): Promise<never> {
  // An unreadable poll cannot establish the accepted job's terminal state.
  if (providerFailure.retryable || providerFailure.phase === "decode") {
    throw new ProviderOperationError(providerFailure);
  }
  return completeFailureAndThrow(request, recovery, providerFailure);
}

async function completeFailureAndThrow<Result>(
  request: AsyncDirectMediaRequest<Result>,
  recovery: DirectMediaTaskRecovery,
  providerFailure: ProviderFailure,
): Promise<never> {
  try {
    const observation = await request.observe_failure({
      failure: providerFailure,
      recovery,
    });
    if (observation.task_id !== recovery.identity.task_id) throw new Error("Wrong failure task");
    await request.store.complete({
      expected_state: "polling",
      identity: recovery.identity,
      observation,
    });
  } catch {
    await detach(request, recovery);
  }
  throw new ProviderOperationError(providerFailure);
}

async function cancelOrDetach<Result>(
  request: AsyncDirectMediaRequest<Result>,
  recovery: DirectMediaTaskRecovery,
  status: "queued" | "running",
): Promise<never> {
  if (request.local_cancel_only || request.preserve_accepted_on_interrupt) throw failure(request, "CANCELLED", "cancel", false);
  if (status === "queued") return cancelOwnedOrDetach(request, recovery);
  return detachAndThrow(request, recovery, "CANCEL_UNSAFE");
}

async function cancelOwnedOrDetach<Result>(
  request: AsyncDirectMediaRequest<Result>,
  recovery: DirectMediaTaskRecovery,
): Promise<never> {
  if (request.local_cancel_only || request.preserve_accepted_on_interrupt) throw failure(request, "CANCELLED", "cancel", false);
  if (
    recovery.protocol.supports_cancel &&
    request.protocol.cancel !== undefined
  ) {
    try {
      const result = await request.protocol.cancel(
        recovery.identity.external_task_ref,
        new AbortController().signal,
      );
      if (result === "cancelled") {
        await completeFailureAndThrow(
          request,
          recovery,
          failureValue(request, "CANCELLED", "cancel", false),
        );
      }
      return detachAndThrow(request, recovery, "CANCEL_UNSAFE");
    } catch (value) {
      if (value instanceof ProviderOperationError && value.failure.code === "CANCELLED") throw value;
      return detachAndThrow(request, recovery, "CANCEL_UNSAFE");
    }
  }
  return detachAndThrowCancelled(request, recovery);
}

async function detachAndThrowCancelled<Result>(
  request: AsyncDirectMediaRequest<Result>,
  recovery: DirectMediaTaskRecovery,
): Promise<never> {
  return detachAndThrow(request, recovery, "CANCELLED");
}

async function detachAndThrow<Result>(
  request: AsyncDirectMediaRequest<Result>,
  recovery: DirectMediaTaskRecovery,
  code: "CANCELLED" | "CANCEL_UNSAFE",
): Promise<never> {
  if (!request.local_cancel_only && !request.preserve_accepted_on_interrupt) await detach(request, recovery);
  throw failure(request, code, "cancel", false);
}

async function detach<Result>(
  request: AsyncDirectMediaRequest<Result>,
  recovery: DirectMediaTaskRecovery,
): Promise<void> {
  if (recovery.state === "detached") return;
  try {
    await request.store.transition({
      expected_state: recovery.state as Exclude<DirectMediaTaskBindingState, "detached">,
      identity: recovery.identity,
      next_state: "detached",
    });
  } catch {
    // The original terminal failure remains the caller-visible result.
  }
}

function sameIdentity(
  left: DirectMediaTaskRecovery,
  right: DirectMediaTaskRecovery,
): boolean {
  try {
    return directMediaTaskIdentityKey(left) === directMediaTaskIdentityKey(right);
  } catch {
    return false;
  }
}

function matchesExpectedOperation(
  expected: { readonly operation?: DirectMediaTaskRecovery["operation"] },
  persisted: DirectMediaTaskRecovery,
): boolean {
  return expected.operation === undefined ||
    persisted.operation === expected.operation;
}

function isTaskOwnedMaterialization(
  value: DirectMediaMaterializedResult,
  recovery: DirectMediaTaskRecovery,
): boolean {
  return value.task_id === recovery.identity.task_id &&
    value.artifact.task_id === recovery.identity.task_id &&
    value.kind === recovery.protocol.capability;
}

function asFailure<Result>(
  request: AsyncDirectMediaRequest<Result>,
  value: unknown,
  phase: ProviderFailurePhase,
): ProviderFailure {
  if (value instanceof ProviderOperationError) return value.failure;
  return failureValue(request, "UPSTREAM_UNAVAILABLE", phase, true);
}

function isDefinitePreAcceptanceFailure(failure: ProviderFailure): boolean {
  return [
    "CONFIG_INVALID",
    "CAPABILITY_UNAVAILABLE",
    "AUTHENTICATION_FAILED",
    "PERMISSION_DENIED",
    "QUOTA_EXCEEDED",
    "RATE_LIMITED",
    "UPSTREAM_REJECTED",
  ].includes(failure.code);
}

function failure<Result>(
  request: AsyncDirectMediaRequest<Result>,
  code: ProviderFailureCode,
  phase: ProviderFailurePhase,
  retryable: boolean,
): ProviderOperationError {
  return new ProviderOperationError(failureValue(request, code, phase, retryable));
}

function failureValue<Result>(
  request: AsyncDirectMediaRequest<Result>,
  code: ProviderFailureCode,
  phase: ProviderFailurePhase,
  retryable: boolean,
): ProviderFailure {
  return createProviderFailure({
    ...request.failure_context,
    code,
    detail: "Async direct media operation failed",
    phase,
    retryable,
  });
}

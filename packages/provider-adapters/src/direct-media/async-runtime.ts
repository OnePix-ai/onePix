import {
  ProviderOperationError,
  type ProviderFailure,
  type ProviderFailureCode,
  type ProviderFailurePhase,
} from "@onepix/model-ports";

import { createProviderFailure } from "../core/failure.js";
import { executeProviderOperation } from "../core/operation.js";
import { directMediaTaskIdentityKey } from "./task-bindings.js";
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
  if (signal.aborted) throw failure(request, "CANCELLED", "cancel", false);
  const recovery = await resolveRecovery(request, signal);

  if (recovery.state === "detached") throw failure(request, "CANCELLED", "cancel", false);
  if (signal.aborted) await detachAndThrowCancelled(request, recovery);

  const polling = recovery.state === "submitted"
    ? await request.store.transition({
      expected_state: "submitted",
      identity: recovery.identity,
      next_state: "polling",
    })
    : recovery;

  for (;;) {
    if (signal.aborted) await detachAndThrowCancelled(request, polling);

    let status: AsyncDirectMediaPollResult<Result>;
    try {
      status = await poll(request, polling, signal);
    } catch (value) {
      if (signal.aborted) return detachAndThrowCancelled(request, polling);
      return completeFailureAndThrow(request, polling, asFailure(request, value, "poll"));
    }

    if (status.kind === "pending") {
      if (signal.aborted) await cancelOrDetach(request, polling, status.status);
      continue;
    }
    if (status.kind === "failed") {
      return completeFailureAndThrow(request, polling, status.failure);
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
    if (!sameIdentity(persisted, request.execution.recovery)) {
      throw failure(request, "CANCEL_UNSAFE", "cancel", false);
    }
    return persisted;
  }

  let accepted: AsyncDirectMediaAcceptedTask;
  let submissionStarted = false;
  try {
    accepted = await executeProviderOperation({
      clock: request.retry.clock,
      operation: async () => {
        submissionStarted = true;
        return request.protocol.submit(signal);
      },
      policy: request.retry.policy,
      semantics: "non-idempotent-submit",
      signal,
      sleeper: request.retry.sleeper,
    });
  } catch (value) {
    if (!submissionStarted && signal.aborted) {
      throw failure(request, "CANCELLED", "cancel", false);
    }
    const submissionFailure = asFailure(request, value, "submit");
    if (!signal.aborted && isDefinitePreAcceptanceFailure(submissionFailure)) {
      throw new ProviderOperationError(submissionFailure);
    }
    accepted = await reconcileOrThrow(request, signal);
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
    const recovery = await request.store.bind(bindInput);
    if (recovery.identity.external_task_ref !== accepted.external_task_ref) {
      throw new Error("Unexpected persisted external task reference");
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
    return completeFailureAndThrow(request, recovery, asFailure(request, value, "download"));
  }
  if (!isTaskOwnedMaterialization(materialized, recovery)) {
    return completeFailureAndThrow(request, recovery, failureValue(request, "OUTPUT_INVALID", "download", false));
  }

  await request.store.complete({
    expected_state: "polling",
    identity: recovery.identity,
    observation: { artifact: materialized.artifact, kind: "output" },
  });
  return materialized;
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
  if (
    status === "queued" &&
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
    } catch (value) {
      if (value instanceof ProviderOperationError && value.failure.code === "CANCELLED") throw value;
    }
  }
  return detachAndThrowCancelled(request, recovery);
}

async function detachAndThrowCancelled<Result>(
  request: AsyncDirectMediaRequest<Result>,
  recovery: DirectMediaTaskRecovery,
): Promise<never> {
  await detach(request, recovery);
  throw failure(request, "CANCELLED", "cancel", false);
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

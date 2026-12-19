import type { ProviderConfigSnapshot, SafeProviderProfileV4 } from "@onepix/model-ports";
import type { AsyncDirectMediaPollResult } from "./contracts.js";
import type { DirectMediaModelBinding } from "./model-binding.js";
import {
  verifyDirectMediaTaskRecovery,
  type DirectMediaTaskBindingStore,
  type DirectMediaTaskRecovery,
} from "./task-bindings.js";

// Independent retrieval has no submit body, input resources, or cancellation path.
// Recheck the live binding immediately before using its external id for a GET.
export async function requireAcceptedDownload(
  dependencies: {
    readonly store: Pick<DirectMediaTaskBindingStore, "require">;
    readonly recovery?: DirectMediaTaskRecovery;
    readonly snapshot: ProviderConfigSnapshot;
  },
  binding: DirectMediaModelBinding,
  profile: SafeProviderProfileV4,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const expected = verifyDirectMediaTaskRecovery(dependencies.recovery);
  const recovery = verifyDirectMediaTaskRecovery(await dependencies.store.require(expected.identity));
  const {identity} = recovery;
  if (expected.binding_digest !== recovery.binding_digest || recovery.state !== "polling" ||
      !recovery.request_digest || identity.snapshot_id !== dependencies.snapshot.snapshot_id ||
      identity.model_id !== binding.protocol.model_id || identity.model_version !== binding.protocol.model_version ||
      identity.profile_id !== binding.profile_id || identity.profile_id !== profile.profile_id ||
      identity.provider_id !== profile.provider_id || identity.protocol_digest !== binding.protocol.digest) {
    throw new Error("Cloud download binding unavailable");
  }
  signal.throwIfAborted();
  return {
    recovery,
    externalTaskRef: identity.external_task_ref,
    taskId: identity.task_id,
    correlationId: `correlation_${recovery.binding_digest.slice(0, 26)}`,
  };
}

/** Discard signed URLs and provider payloads before returning a status to the host. */
export function acceptedStatus(value: AsyncDirectMediaPollResult<unknown>) {
  if (value.kind === "pending") return value.status;
  if (value.kind === "succeeded") return "succeeded";
  if (value.failure.phase === "poll" && !value.failure.retryable) {
    if (value.failure.code === "CANCELLED") return "cancelled";
    if (value.failure.code === "UPSTREAM_REJECTED") return "failed";
  }
  throw Error("Cloud status unavailable");
}

export class AcceptedTaskNotReadyError extends Error {
  constructor(readonly remote_status: Exclude<ReturnType<typeof acceptedStatus>,"succeeded">) {
    super("Cloud result unavailable");
  }
}

export function requireReady<T>(value: AsyncDirectMediaPollResult<T>): T {
  if (value.kind !== "succeeded") {
    const status = acceptedStatus(value);
    if (status !== "succeeded") throw new AcceptedTaskNotReadyError(status);
    throw Error("Cloud status unavailable");
  }
  return value.result;
}

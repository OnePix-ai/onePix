import {
  providerFailureSchema,
  ProviderOperationError,
  redactGenerationDetail,
  type ProviderFailure,
  type ProviderFailureCode,
} from "@onepix/model-ports";

const neverRetry = new Set<ProviderFailureCode>([
  "CONFIG_INVALID",
  "CAPABILITY_UNAVAILABLE",
  "AUTHENTICATION_FAILED",
  "PERMISSION_DENIED",
  "QUOTA_EXCEEDED",
  "SUBMISSION_UNKNOWN",
  "OUTPUT_INVALID",
  "OUTPUT_REJECTED",
  "CANCELLED",
  "CANCEL_UNSAFE",
]);

export type ProviderFailureContext = Omit<
  ProviderFailure,
  "code" | "detail" | "retry_after_ms" | "retryable"
>;

export function createProviderFailure(input: ProviderFailure): ProviderFailure {
  return Object.freeze(providerFailureSchema.parse({
    ...input,
    detail: redactGenerationDetail(input.detail),
    retryable: input.retryable && !neverRetry.has(input.code),
  })) as ProviderFailure;
}

export function normalizeProviderThrown(
  value: unknown,
  context: ProviderFailureContext,
): ProviderOperationError {
  if (value instanceof ProviderOperationError) {
    return new ProviderOperationError(createProviderFailure(value.failure));
  }

  return new ProviderOperationError(createProviderFailure({
    ...context,
    code: "UPSTREAM_UNAVAILABLE",
    detail: "Provider operation failed",
    retryable: true,
  }));
}

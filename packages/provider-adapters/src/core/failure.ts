import type { TemporaryVideoUploadError } from "../direct-media/temporary-video-upload-error.js";
import {
  providerFailureSchema,
  ProviderOperationError,
  redactGenerationDetail,
  type ProviderFailure,
  type ModelDescriptor,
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

export function temporaryVideoUploadOperationError(
  error: TemporaryVideoUploadError,
  model: Pick<ModelDescriptor, "adapter" | "model_id" | "provider_id">,
  correlationId: string,
): ProviderOperationError {
  return new ProviderOperationError(createProviderFailure({
    ...error.failure, adapter: model.adapter, model_id: model.model_id, provider_id: model.provider_id,
    correlation_id: correlationId, retryable: false,
  }));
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

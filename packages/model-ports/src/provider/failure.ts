import { temporaryVideoUploadFailureMessage } from "./temporary-video-upload-failures.js";
import { z } from "zod";
import {
  providerLocalConfigurationIssueSchema,
  providerRateLimitDiagnosticV1Schema,
  type OnePixErrorCode,
  type OnePixErrorRecord,
  type ProviderRateLimitDiagnosticV1,
} from "@onepix/domain";
import {textGenerationOutputDiagnosticV1Schema,type TextGenerationOutputDiagnosticV1} from "../generation/output-diagnostic.js";

import {
  adapterIdentitySchema,
  correlationIdSchema,
  safeGenerationDetailSchema,
  type AdapterIdentity,
} from "../generation/common.js";

const providerIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u);
const modelIdSchema = z.string().min(1).max(128);

export const providerFailureCodeSchema = z.enum([
  "CONFIG_INVALID",
  "CAPABILITY_UNAVAILABLE",
  "AUTHENTICATION_FAILED",
  "PERMISSION_DENIED",
  "RATE_LIMITED",
  "QUOTA_EXCEEDED",
  "NETWORK_UNAVAILABLE",
  "TIMEOUT",
  "UPSTREAM_UNAVAILABLE",
  "UPSTREAM_REJECTED",
  "SUBMISSION_UNKNOWN",
  "OUTPUT_INVALID",
  "OUTPUT_REJECTED",
  "DOWNLOAD_FAILED",
  "CANCELLED",
  "CANCEL_UNSAFE",
]);
export type ProviderFailureCode = z.infer<typeof providerFailureCodeSchema>;

export {
  providerLocalConfigurationIssueSchema,
  providerRateLimitDiagnosticV1Schema,
  type ProviderRateLimitDiagnosticV1,
};

export const providerFailurePhaseSchema = z.enum([
  "configure",
  "connect",
  "submit",
  "poll",
  "download",
  "decode",
  "cancel",
]);
export type ProviderFailurePhase = z.infer<typeof providerFailurePhaseSchema>;

export interface ProviderFailure {
  readonly output_diagnostic?:TextGenerationOutputDiagnosticV1;
  readonly rate_limit_diagnostic?: ProviderRateLimitDiagnosticV1;
  readonly adapter: AdapterIdentity;
  readonly code: ProviderFailureCode;
  readonly correlation_id: string;
  readonly detail: string;
  readonly model_id?: string;
  readonly phase: ProviderFailurePhase;
  readonly provider_id: string;
  readonly retry_after_ms?: number;
  readonly retryable: boolean;
}

export const providerFailureSchema = z.object({
  output_diagnostic:textGenerationOutputDiagnosticV1Schema.optional(),
  rate_limit_diagnostic: providerRateLimitDiagnosticV1Schema.optional(),
  adapter: adapterIdentitySchema,
  code: providerFailureCodeSchema,
  correlation_id: correlationIdSchema,
  detail: safeGenerationDetailSchema,
  model_id: modelIdSchema.optional(),
  phase: providerFailurePhaseSchema,
  provider_id: providerIdSchema,
  retry_after_ms: z.number().int().safe().nonnegative().optional(),
  retryable: z.boolean(),
}).strict();

export class ProviderOperationError extends Error {
  readonly failure: ProviderFailure;

  constructor(failure: unknown) {
    super("Provider operation failed");
    this.name = "ProviderOperationError";
    this.failure = Object.freeze(providerFailureSchema.parse(failure)) as ProviderFailure;
  }
}

const providerErrorCodes = {
  AUTHENTICATION_FAILED: "AUTH_FAILED",
  CANCELLED: "TASK_CANCELLED",
  CANCEL_UNSAFE: "PROVIDER_REJECTED",
  CAPABILITY_UNAVAILABLE: "CONFIG_MISSING",
  CONFIG_INVALID: "CONFIG_MISSING",
  DOWNLOAD_FAILED: "PROVIDER_TRANSIENT",
  NETWORK_UNAVAILABLE: "PROVIDER_TRANSIENT",
  OUTPUT_INVALID: "PROVIDER_REJECTED",
  OUTPUT_REJECTED: "PROVIDER_REJECTED",
  PERMISSION_DENIED: "PROVIDER_REJECTED",
  QUOTA_EXCEEDED: "PROVIDER_REJECTED",
  RATE_LIMITED: "PROVIDER_RATE_LIMITED",
  SUBMISSION_UNKNOWN: "PROVIDER_REJECTED",
  TIMEOUT: "PROVIDER_TRANSIENT",
  UPSTREAM_REJECTED: "PROVIDER_REJECTED",
  UPSTREAM_UNAVAILABLE: "PROVIDER_TRANSIENT",
} as const satisfies Record<ProviderFailureCode, OnePixErrorCode>;

export function providerFailureErrorCode(code: ProviderFailureCode) {
  return providerErrorCodes[code];
}

/** Only allowlisted request metadata belongs in persistent task errors. */
export function providerFailureDiagnostic({ code, correlation_id, detail, phase, provider_id }: ProviderFailure) {
  const issue = code === "CONFIG_INVALID" ? providerLocalConfigurationIssueSchema.safeParse(detail).data : undefined;
  return { code, correlation_id, phase, provider_id, ...(issue === undefined ? {} : { configuration_issue: issue }) };
}

/** Adapter retryability alone cannot authorize retrying an entire pipeline stage. */
export function providerFailureToTaskError(failure: ProviderFailure): OnePixErrorRecord {
  return {
    code: providerFailureErrorCode(failure.code),
    message: temporaryVideoUploadFailureMessage(failure) ?? (failure.code === "TIMEOUT" ? "Provider request timed out"
      : failure.code === "SUBMISSION_UNKNOWN" ? "Provider request outcome is unknown"
        : failure.code === "CANCELLED" ? "Task cancelled" : `Provider operation failed (${failure.code})`),
    retryable: false,
    diagnostic: { provider: providerFailureDiagnostic(failure) },
  };
}

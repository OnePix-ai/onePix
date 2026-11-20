import { z } from "zod";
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

export const providerLocalConfigurationIssueSchema = z.enum([
  "provider_credential_unavailable",
  "provider_endpoint_rejected",
]);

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

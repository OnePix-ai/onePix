import { z } from "zod";

import { historyTextSchema } from "./history.js";

export const onePixErrorCodeSchema = z.enum([
  "INPUT_INVALID",
  "CONFIG_MISSING",
  "CONFIG_INVALID",
  "AUTH_FAILED",
  "PROVIDER_RATE_LIMITED",
  "PROVIDER_TRANSIENT",
  "PROVIDER_REJECTED",
  "WORKFLOW_FAILED",
  "TEMPLATE_INVALID",
  "RENDER_FAILED",
  "MEDIA_ENCODE_FAILED",
  "STORAGE_FAILED",
  "TASK_CANCELLED",
  "TASK_INTERRUPTED",
  "PIPELINE_NOT_FOUND",
]);

export const providerLocalConfigurationIssueSchema = z.enum([
  "provider_credential_unavailable",
  "provider_endpoint_rejected",
  "provider_target_invalid",
  "provider_proxy_invalid",
  "provider_target_dns_rejected",
  "provider_proxy_dns_rejected",
]);

const providerDiagnosticSchema = z.object({
  code: z.string().regex(/^[A-Z][A-Z_]{0,63}$/u),
  configuration_issue: providerLocalConfigurationIssueSchema.optional(),
  correlation_id: z.string().regex(/^correlation_[a-z0-9]{26}$/u),
  phase: z.string().regex(/^[a-z][a-z_]{0,31}$/u),
  provider_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
}).strict();

const errorDiagnosticSchema = z.object({
  stage: z.string().regex(/^[a-z][a-z_]{0,63}$/u).optional(),
  provider: providerDiagnosticSchema.optional(),
}).strict();

export const onePixErrorRecordSchema = z
  .object({
    code: onePixErrorCodeSchema,
    message: historyTextSchema.pipe(z.string().min(1).max(1_024)),
    retryable: z.boolean(),
    diagnostic: errorDiagnosticSchema.optional(),
  })
  .strict();

export type OnePixErrorCode = z.infer<typeof onePixErrorCodeSchema>;
export type OnePixErrorRecord = z.infer<typeof onePixErrorRecordSchema>;

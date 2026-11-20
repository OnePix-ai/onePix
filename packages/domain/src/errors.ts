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

export const onePixErrorRecordSchema = z
  .object({
    code: onePixErrorCodeSchema,
    message: historyTextSchema.pipe(z.string().min(1).max(1_024)),
    retryable: z.boolean(),
  })
  .strict();

export type OnePixErrorCode = z.infer<typeof onePixErrorCodeSchema>;
export type OnePixErrorRecord = z.infer<typeof onePixErrorRecordSchema>;

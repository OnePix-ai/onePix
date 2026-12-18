import { z } from "zod";

import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";

import { mediaLimits } from "./policy.js";

export const mediaDiagnosticCodeSchema = z.enum([
  "MEDIA_BINARY_MISSING",
  "MEDIA_BINARY_UNTRUSTED",
  "MEDIA_CODEC_UNAVAILABLE",
  "MEDIA_INPUT_INVALID",
  "MEDIA_PROCESS_FAILED",
  "MEDIA_TIMEOUT",
  "MEDIA_CANCELLED",
  "MEDIA_OUTPUT_INVALID",
  "RENDER_BUNDLE_INVALID",
  "RENDER_RESOURCE_DENIED",
  "RENDER_NAVIGATION_BLOCKED",
  "RENDER_TIMEOUT",
  "SPEECH_UNAVAILABLE",
  "DOWNLOAD_POLICY_DENIED",
  "DOWNLOAD_UNAVAILABLE",
  "DOWNLOAD_INTEGRITY_FAILED",
]);

export const mediaDiagnosticSchema = z
  .object({
    adapter: z
      .object({
        id: z.string().min(1),
        version: z.string().min(1),
      })
      .strict()
      .optional(),
    artifact_ref: artifactRefSchema.optional(),
    code: mediaDiagnosticCodeSchema,
    affected_ids: z.array(z.string().min(1)).optional(),
    composition_code: z.enum(["INVALID", "LIMIT", "GAP", "MISSING_CONTENT", "SOURCE_RANGE", "SOURCE_TIMING", "TEXT_EVIDENCE", "MOTION_UNFULFILLED", "OUTPUT_INVALID"]).optional(),
    correlation_id: z.string().regex(/^correlation_[a-z0-9]{26}$/u),
    detail: z.string().min(1),
    exit_code: z.number().int().optional(),
    resource_ref: resourceRefSchema.optional(),
    retryable: z.boolean(),
    stage: z.enum(["download", "media", "render", "speech"]),
    stderr_tail: z.string().max(mediaLimits.ffmpegLogBytes).optional(),
  })
  .strict();

export type MediaDiagnosticCode = z.infer<typeof mediaDiagnosticCodeSchema>;
export type MediaDiagnostic = z.infer<typeof mediaDiagnosticSchema>;

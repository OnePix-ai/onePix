import { z } from "zod";

import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";

import { m3Limits } from "./policy.js";

export const m3DiagnosticCodeSchema = z.enum([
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
  "DOWNLOAD_INTEGRITY_FAILED",
]);

export const m3DiagnosticSchema = z
  .object({
    adapter: z
      .object({
        id: z.string().min(1),
        version: z.string().min(1),
      })
      .strict()
      .optional(),
    artifact_ref: artifactRefSchema.optional(),
    code: m3DiagnosticCodeSchema,
    correlation_id: z.string().regex(/^correlation_[a-z0-9]{26}$/u),
    detail: z.string().min(1),
    exit_code: z.number().int().optional(),
    resource_ref: resourceRefSchema.optional(),
    retryable: z.boolean(),
    stage: z.enum(["download", "media", "render", "speech"]),
    stderr_tail: z.string().max(m3Limits.ffmpegLogBytes).optional(),
  })
  .strict();

export type M3DiagnosticCode = z.infer<typeof m3DiagnosticCodeSchema>;
export type M3Diagnostic = z.infer<typeof m3DiagnosticSchema>;

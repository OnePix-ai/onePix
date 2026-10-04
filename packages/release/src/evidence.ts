import { z } from "zod";

export const localReleaseEvidenceStateV1Schema = z.object({
  local_status: z.literal("LOCAL_PASS"),
  schema_version: z.literal(1),
  trusted_status: z.literal("TRUSTED_DEFERRED"),
}).strict();

export const trustedReleaseEvidenceStateV1Schema = z.object({
  local_status: z.literal("LOCAL_PASS"),
  schema_version: z.literal(1),
  targets: z.tuple([
    z.literal("darwin-x64"),
    z.literal("darwin-arm64"),
    z.literal("win32-x64"),
    z.literal("linux-x64"),
  ]),
  trusted_status: z.literal("TRUSTED_PASS"),
}).strict();

export type LocalReleaseEvidenceStateV1 = z.infer<
  typeof localReleaseEvidenceStateV1Schema
>;
export type TrustedReleaseEvidenceStateV1 = z.infer<
  typeof trustedReleaseEvidenceStateV1Schema
>;

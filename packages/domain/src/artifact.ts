import { z } from "zod";

import { isoDateTimeSchema, taskIdSchema } from "./ids.js";

function isRelativeArtifactPath(value: string): boolean {
  if (value.startsWith("/") || value.includes("\\") || value.includes("\0")) {
    return false;
  }
  const normalizationSentinels = new Set(["$DATETIME", "$ROOT", "$TASK"]);
  return value
    .split("/")
    .every(
      (segment) =>
        segment.length > 0 &&
        segment !== "." &&
        segment !== ".." &&
        !normalizationSentinels.has(segment),
    );
}

export const relativeArtifactPathSchema = z
  .string()
  .min(1)
  .refine(isRelativeArtifactPath, "Expected a safe relative artifact path");

export const artifactRecordSchema = z
  .object({
    created_at: isoDateTimeSchema,
    kind: z.string().min(1).max(128),
    path: relativeArtifactPathSchema,
    schema_version: z.literal(1),
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    size: z.number().int().min(0),
    task_id: taskIdSchema,
  })
  .strict();

export type RelativeArtifactPath = z.infer<typeof relativeArtifactPathSchema>;
export type ArtifactRecord = z.infer<typeof artifactRecordSchema>;

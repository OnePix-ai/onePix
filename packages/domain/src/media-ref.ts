import { z } from "zod";

import { isoDateTimeSchema, taskIdSchema } from "./ids.js";

export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);

export const resourceRefSchema = z
  .object({
    digest: sha256Schema,
    id: z.string().regex(/^res_[a-z0-9]{26}$/u),
    schema_version: z.literal(1),
    task_id: taskIdSchema,
  })
  .strict()
  .brand<"ResourceRef">();

export const artifactRefSchema = z
  .object({
    digest: sha256Schema,
    id: z.string().regex(/^art_[a-z0-9]{26}$/u),
    kind: z.enum(["audio", "image", "video"]),
    schema_version: z.literal(1),
    task_id: taskIdSchema,
  })
  .strict()
  .brand<"ArtifactRef">();

export const previewRefSchema = z
  .object({
    digest: sha256Schema,
    expires_at: isoDateTimeSchema,
    id: z.string().regex(/^preview_[a-z0-9]{26}$/u),
    schema_version: z.literal(1),
    task_id: taskIdSchema,
  })
  .strict()
  .brand<"PreviewRef">();

export type ResourceRef = z.infer<typeof resourceRefSchema>;
export type ArtifactRef = z.infer<typeof artifactRefSchema>;
export type PreviewRef = z.infer<typeof previewRefSchema>;

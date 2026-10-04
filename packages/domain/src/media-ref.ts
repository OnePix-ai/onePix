import { z } from "zod";

import { contractVersionSchema, isoDateTimeSchema, taskIdSchema } from "./ids.js";

export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);

export const templateBundleRefSchema = z
  .object({
    digest: sha256Schema,
    id: z.string().regex(/^onepix\.[1-9][0-9]*x[1-9][0-9]*\.[a-z0-9]+(?:-[a-z0-9]+)*$/u),
    version: contractVersionSchema,
  })
  .strict()
  .brand<"TemplateBundleRef">();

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

export const previewMediaExtensions = {
  "image/png":"png", "image/jpeg":"jpg", "image/webp":"webp",
  "video/mp4":"mp4", "audio/wav":"wav", "audio/mpeg":"mp3", "audio/mp4":"m4a",
} as const;
export const previewMediaTypeSchema = z.enum(["image/png","image/jpeg","image/webp","video/mp4","audio/wav","audio/mpeg","audio/mp4"]);
export const previewRefSchema = z
  .object({
    media_type: previewMediaTypeSchema.optional(),
    digest: sha256Schema,
    expires_at: isoDateTimeSchema,
    id: z.string().regex(/^preview_[a-z0-9]{26}$/u),
    schema_version: z.literal(1),
    task_id: taskIdSchema,
  })
  .strict()
  .brand<"PreviewRef">();

export const playbackRefSchema = z
  .object({
    digest: sha256Schema,
    expires_at: isoDateTimeSchema,
    id: z.string().regex(/^playback_[a-z0-9]{26}$/u),
    media_type: z.literal("video/mp4"),
    schema_version: z.literal(1),
    task_id: taskIdSchema,
    url: z.string(),
  })
  .strict()
  .superRefine((reference, context) => {
    const expected = `onepix-media://${reference.id}/${reference.digest}.mp4`;
    if (reference.url !== expected) {
      context.addIssue({
        code: "custom",
        message: "Playback URL must match the opaque playback identity",
        path: ["url"],
      });
    }
  })
  .brand<"PlaybackRef">();

export type ResourceRef = z.infer<typeof resourceRefSchema>;
export type ArtifactRef = z.infer<typeof artifactRefSchema>;
export type PreviewRef = z.infer<typeof previewRefSchema>;
export type PlaybackRef = z.infer<typeof playbackRefSchema>;
export type TemplateBundleRef = z.infer<typeof templateBundleRefSchema>;

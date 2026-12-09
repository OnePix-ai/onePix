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
  "video/mp4":"mp4", "video/quicktime":"mov", "audio/wav":"wav", "audio/mpeg":"mp3", "audio/mp4":"m4a",
} as const;
export const previewMediaTypeSchema = z.enum(["image/png","image/jpeg","image/webp","video/mp4","video/quicktime","audio/wav","audio/mpeg","audio/mp4"]);
export function videoTypeFromPath(path: string): "video/mp4" | "video/quicktime" | undefined {
  if (/\.mp4$/iu.test(path)) return "video/mp4";
  if (/\.mov$/iu.test(path)) return "video/quicktime";
  return undefined;
}

export function videoTypeFromSignature(bytes: Uint8Array): "video/mp4" | "video/quicktime" | undefined {
  if (bytes.length < 12 || String.fromCharCode(...bytes.subarray(4, 8)) !== "ftyp") return undefined;
  return String.fromCharCode(...bytes.subarray(8, 12)) === "qt  " ? "video/quicktime" : "video/mp4";
}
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
    media_type: z.enum(["video/mp4", "video/quicktime"]),
    schema_version: z.literal(1),
    task_id: taskIdSchema,
    url: z.string(),
  })
  .strict()
  .superRefine((reference, context) => {
    const expected = `onepix-media://${reference.id}/${reference.digest}.${previewMediaExtensions[reference.media_type]}`;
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

/** Measured source clocks are domain evidence, independent of media execution. */
export interface ExactMediaTiming {
  readonly schema_version: 1;
  readonly stream_index: number;
  readonly time_base?: { readonly numerator: number; readonly denominator: number } | undefined;
  readonly start_ticks?: string | undefined;
  readonly duration_ticks?: string | undefined;
  readonly decoded_frames?: string | undefined;
}

const safeInteger = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const rational = z.object({
  numerator: safeInteger.min(1),
  denominator: safeInteger.min(1),
}).strict();
const positiveTicks = z.string().max(19).refine((value) =>
  /^[1-9][0-9]{0,18}$/u.test(value) && BigInt(value) <= 9223372036854775807n,
  "Expected positive signed-64-bit integer text",
);
const signedTicks = z.string().max(20).refine((value) =>
  /^(?:0|-?[1-9][0-9]{0,18})$/u.test(value) &&
  BigInt(value) >= -9223372036854775808n && BigInt(value) <= 9223372036854775807n,
  "Expected signed-64-bit integer text",
);

export const exactMediaTimingSchema = z.object({
  schema_version: z.literal(1),
  stream_index: safeInteger,
  time_base: rational.readonly().optional(),
  start_ticks: signedTicks.optional(),
  duration_ticks: positiveTicks.optional(),
  decoded_frames: positiveTicks.optional(),
}).strict().superRefine((timing, context) => {
  if ((timing.start_ticks !== undefined || timing.duration_ticks !== undefined) && timing.time_base === undefined) {
    context.addIssue({ code: "custom", message: "Tick evidence requires a time base" });
  }
  if (timing.start_ticks === undefined && timing.duration_ticks === undefined && timing.decoded_frames === undefined) {
    context.addIssue({ code: "custom", message: "Exact timing requires measured evidence" });
  }
}).readonly() satisfies z.ZodType<ExactMediaTiming>;

const sourceRangeSchema = z.object({
  source_in_frame: safeInteger,
  duration_frames: safeInteger.min(1),
  fps: rational.refine(({ numerator, denominator }) =>
    numerator / denominator >= 1 && numerator / denominator <= 120,
    "Frame rate must be between 1 and 120",
  ),
}).strict().refine((range) => Number.isSafeInteger(range.source_in_frame + range.duration_frames),
  "Source frame end must be safe",
);

/** Source frames are relative to normalized source start, not absolute stream PTS. */
export function exactSourceRangeFits(
  rawTiming: ExactMediaTiming,
  rawRange: z.infer<typeof sourceRangeSchema>,
): boolean {
  const timing = exactMediaTimingSchema.parse(rawTiming);
  const range = sourceRangeSchema.parse(rawRange);
  if (timing.duration_ticks === undefined || timing.time_base === undefined) return false;
  const available = BigInt(timing.duration_ticks) * BigInt(timing.time_base.numerator) * BigInt(range.fps.numerator);
  const required = BigInt(range.source_in_frame + range.duration_frames) * BigInt(range.fps.denominator) * BigInt(timing.time_base.denominator);
  return available >= required;
}

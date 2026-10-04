import { z } from "zod";

import { relativeArtifactPathSchema } from "./artifact.js";
import { isoDateTimeSchema, taskIdSchema } from "./ids.js";

const jsonRecordSchema = z.record(z.string(), z.json());
const nullableJsonRecordSchema = jsonRecordSchema.nullable().default(null);
const nullablePathSchema = relativeArtifactPathSchema.nullable().default(null);
const nullableStringSchema = z.string().nullable().default(null);

const storyboardConfigInputSchema = z
  .object({
    api_video_params: nullableJsonRecordSchema,
    frame_template: z.string().min(1).default("1080x1920/default.html"),
    image_height: z.number().int().positive().optional(),
    image_width: z.number().int().positive().optional(),
    image_workflow: z.string().nullable().optional(),
    max_image_prompt_words: z.number().int().min(0).default(60),
    max_narration_words: z.number().int().min(0).default(20),
    media_height: z.number().int().positive().optional(),
    media_width: z.number().int().positive().optional(),
    media_workflow: z.string().nullable().optional(),
    min_image_prompt_words: z.number().int().min(0).default(30),
    min_narration_words: z.number().int().min(0).default(5),
    n_storyboard: z.number().int().min(0).default(5),
    ref_audio: z.string().nullable().default(null),
    task_id: taskIdSchema.nullable().default(null),
    template_params: nullableJsonRecordSchema,
    tts_inference_mode: z.string().min(1).default("local"),
    tts_speed: z.number().nullable().default(null),
    tts_workflow: z.string().nullable().default(null),
    video_fps: z.number().finite().positive().default(30),
    voice_id: z.string().nullable().default(null),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.media_width === undefined && value.image_width === undefined) {
      context.addIssue({ code: "custom", message: "media_width is required" });
    }
    if (value.media_height === undefined && value.image_height === undefined) {
      context.addIssue({ code: "custom", message: "media_height is required" });
    }
    if (
      value.media_width !== undefined &&
      value.image_width !== undefined &&
      value.media_width !== value.image_width
    ) {
      context.addIssue({ code: "custom", message: "image_width conflicts with media_width" });
    }
    if (
      value.media_height !== undefined &&
      value.image_height !== undefined &&
      value.media_height !== value.image_height
    ) {
      context.addIssue({ code: "custom", message: "image_height conflicts with media_height" });
    }
    if (
      Object.hasOwn(value, "media_workflow") &&
      Object.hasOwn(value, "image_workflow") &&
      value.media_workflow !== value.image_workflow
    ) {
      context.addIssue({ code: "custom", message: "image_workflow conflicts with media_workflow" });
    }
  });

export const storyboardConfigSchema = storyboardConfigInputSchema.transform((value) => ({
  api_video_params: value.api_video_params,
  frame_template: value.frame_template,
  max_image_prompt_words: value.max_image_prompt_words,
  max_narration_words: value.max_narration_words,
  media_height: value.media_height ?? value.image_height!,
  media_width: value.media_width ?? value.image_width!,
  media_workflow: Object.hasOwn(value, "media_workflow")
    ? (value.media_workflow ?? null)
    : (value.image_workflow ?? null),
  min_image_prompt_words: value.min_image_prompt_words,
  min_narration_words: value.min_narration_words,
  n_storyboard: value.n_storyboard,
  ref_audio: value.ref_audio,
  task_id: value.task_id,
  template_params: value.template_params,
  tts_inference_mode: value.tts_inference_mode,
  tts_speed: value.tts_speed,
  tts_workflow: value.tts_workflow,
  video_fps: value.video_fps,
  voice_id: value.voice_id,
}));

export const configSnapshotSchema = z
  .object({
    schema_version: z.literal(1),
    task_id: taskIdSchema,
    config: storyboardConfigSchema,
  })
  .strict();

export const storyboardFrameSchema = z
  .object({
    audio_path: nullablePathSchema,
    composed_image_path: nullablePathSchema,
    created_at: isoDateTimeSchema.optional(),
    duration: z.number().min(0).default(0),
    image_path: nullablePathSchema,
    image_prompt: nullableStringSchema,
    index: z.number().int().min(0),
    media_type: z.enum(["image", "video"]).nullable().default(null),
    narration: z.string(),
    video_path: nullablePathSchema,
    video_segment_path: nullablePathSchema,
  })
  .strict();

export const contentMetadataSchema = z
  .object({
    author: nullableStringSchema,
    cover_url: nullableStringSchema,
    genre: nullableStringSchema,
    publication_year: nullableStringSchema,
    subtitle: nullableStringSchema,
    summary: nullableStringSchema,
    title: z.string(),
  })
  .strict();

export const storyboardSchema = z
  .object({
    completed_at: isoDateTimeSchema.nullable().default(null),
    config: storyboardConfigSchema,
    content_metadata: contentMetadataSchema.nullable().default(null),
    created_at: isoDateTimeSchema.optional(),
    final_video_path: relativeArtifactPathSchema.nullable().default(null),
    frames: z.array(storyboardFrameSchema).default([]),
    title: z.string(),
    total_duration: z.number().min(0).default(0),
  })
  .strict();

export type StoryboardConfig = z.infer<typeof storyboardConfigSchema>;
export type ConfigSnapshotV1 = z.infer<typeof configSnapshotSchema>;
export type StoryboardFrame = z.infer<typeof storyboardFrameSchema>;
export type ContentMetadata = z.infer<typeof contentMetadataSchema>;
export type Storyboard = z.infer<typeof storyboardSchema>;

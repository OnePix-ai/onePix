import { z } from "zod";

const minimaxExtraInfoSchema = z.object({
  audio_channel: z.number().int().safe().positive(),
  audio_format: z.enum(["mp3", "wav"]),
  audio_length: z.number().int().safe().nonnegative(),
  audio_sample_rate: z.number().int().safe().positive(),
  audio_size: z.number().int().safe().positive(),
  bitrate: z.number().int().safe().positive(),
  usage_characters: z.number().int().safe().nonnegative(),
  word_count: z.number().int().safe().nonnegative(),
}).strict();

export const minimaxTtsResponseSchema = z.object({
  base_resp: z.object({
    status_code: z.literal(0),
    status_msg: z.string().min(1).max(256),
  }).strict(),
  data: z.object({
    audio: z.string().min(1),
    status: z.literal(2),
  }).strict(),
  extra_info: minimaxExtraInfoSchema.optional(),
  trace_id: z.string().min(1).max(256).optional(),
}).strict();

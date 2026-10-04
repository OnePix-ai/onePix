import { z } from "zod";

const usageSchema = z.object({
  completion_tokens: z.number().int().nonnegative(),
  completion_tokens_details: z.object({
    reasoning_tokens: z.number().int().nonnegative(),
  }).strict().nullable().optional(),
  prompt_tokens: z.number().int().nonnegative(),
  prompt_tokens_details: z.object({
    audio_tokens: z.number().int().nonnegative().optional(),
    cached_tokens: z.number().int().nonnegative().optional(),
    image_tokens: z.number().int().nonnegative().optional(),
    video_tokens: z.number().int().nonnegative().optional(),
  }).strict().nullable().optional(),
  total_tokens: z.number().int().nonnegative(),
}).strict();

export const mimoTtsResponseSchema = z.object({
  choices: z.array(z.object({
    finish_reason: z.literal("stop"),
    index: z.literal(0),
    message: z.object({
      audio: z.object({
        data: z.string().min(1),
        expires_at: z.null(),
        id: z.string().min(1),
        transcript: z.null(),
      }).strict(),
      content: z.string().optional(),
      reasoning_content: z.string().optional(),
      role: z.literal("assistant"),
      tool_calls: z.null().optional(),
    }).strict(),
  }).strict()).length(1),
  created: z.number().int().nonnegative(),
  id: z.string().min(1),
  model: z.literal("mimo-v2.5-tts"),
  object: z.literal("chat.completion"),
  usage: usageSchema.nullable(),
}).strict();

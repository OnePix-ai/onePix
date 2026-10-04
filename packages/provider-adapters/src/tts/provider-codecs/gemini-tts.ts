import { z } from "zod";

const modalityTokensSchema = z.object({
  modality: z.enum(["text", "image", "audio", "video", "document"]),
  tokens: z.number().int().nonnegative(),
}).strict();

const usageSchema = z.object({
  cached_tokens_by_modality: z.array(modalityTokensSchema).optional(),
  input_tokens_by_modality: z.array(modalityTokensSchema).optional(),
  output_tokens_by_modality: z.array(modalityTokensSchema).optional(),
  tool_use_tokens_by_modality: z.array(modalityTokensSchema).optional(),
  total_cached_tokens: z.number().int().nonnegative().optional(),
  total_input_tokens: z.number().int().nonnegative().optional(),
  total_output_tokens: z.number().int().nonnegative().optional(),
  total_thought_tokens: z.number().int().nonnegative().optional(),
  total_tokens: z.number().int().nonnegative().optional(),
  total_tool_use_tokens: z.number().int().nonnegative().optional(),
}).strict();

const audioContentSchema = z.object({
  channels: z.number().int().positive().optional(),
  data: z.string().min(1),
  mime_type: z.enum([
    "audio/aac",
    "audio/aiff",
    "audio/alaw",
    "audio/flac",
    "audio/l16",
    "audio/m4a",
    "audio/mp3",
    "audio/mpeg",
    "audio/mulaw",
    "audio/ogg",
    "audio/opus",
    "audio/wav",
  ]),
  sample_rate: z.number().int().positive().optional(),
  type: z.literal("audio"),
}).strict();

export const geminiTtsResponseSchema = z.object({
  created: z.string().datetime({ offset: true }),
  id: z.string().min(1),
  model: z.literal("gemini-3.1-flash-tts-preview"),
  object: z.literal("interaction"),
  status: z.literal("completed"),
  steps: z.array(z.object({
    content: z.array(audioContentSchema).length(1),
    type: z.literal("model_output"),
  }).strict()).length(1),
  updated: z.string().datetime({ offset: true }),
  usage: usageSchema.optional(),
}).strict();

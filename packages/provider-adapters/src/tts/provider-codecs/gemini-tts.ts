import { readReportedModelId } from "../../core/reported-model.js";
import { z } from "zod";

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
  model: z.unknown().transform(readReportedModelId).optional(),
  object: z.literal("interaction"),
  status: z.literal("completed"),
  steps: z.array(z.object({
    content: z.array(audioContentSchema).length(1),
    type: z.literal("model_output"),
  }).strict()).length(1),
  error: z.null().optional(),
});

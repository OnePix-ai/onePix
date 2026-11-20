import { readReportedModelId } from "../../core/reported-model.js";
import { z } from "zod";

export const mimoTtsResponseSchema = z.object({
  choices: z.array(z.object({
    finish_reason: z.literal("stop"),
    index: z.literal(0),
    message: z.object({
      audio: z.object({
        data: z.string().min(1),
      }),
      content: z.string().nullish(),
      reasoning_content: z.string().optional(),
      role: z.literal("assistant"),
      tool_calls: z.null().optional(),
    }).strict(),
  }).strict()).length(1),
  model: z.unknown().transform(readReportedModelId).optional(),
  object: z.literal("chat.completion"),
  error: z.null().optional(),
});

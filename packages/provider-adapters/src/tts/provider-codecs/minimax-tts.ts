import { readReportedModelId } from "../../core/reported-model.js";
import { z } from "zod";

export const minimaxTtsResponseSchema = z.object({
  base_resp: z.object({
    status_code: z.literal(0),
  }),
  data: z.object({
    audio: z.string().min(1),
    status: z.literal(2),
  }).strict(),
  model: z.unknown().transform(readReportedModelId).optional(),
  error: z.null().optional(),
});

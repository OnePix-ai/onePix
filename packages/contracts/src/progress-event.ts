import { z } from "zod";

export const progressEventSchema = z
  .object({
    action: z.string().optional(),
    event_type: z.string(),
    extra_info: z.string().optional(),
    frame_current: z.number().optional(),
    frame_total: z.number().optional(),
    progress: z.number().min(0).max(1),
    step: z.number().optional(),
  })
  .strict();

export type ProgressEvent = z.infer<typeof progressEventSchema>;

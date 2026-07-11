import { z } from "zod";

export const progressEventSchema = z
  .object({
    action: z.string().optional(),
    eventType: z.string(),
    extraInfo: z.string().optional(),
    frameCurrent: z.number().optional(),
    frameTotal: z.number().optional(),
    progress: z.number().min(0).max(1),
    step: z.number().optional(),
  })
  .strict();

export type ProgressEvent = z.infer<typeof progressEventSchema>;

import { z } from "zod";

const nullableOptionalString = z.string().nullable().optional();
const nullableOptionalNumber = z.number().nullable().optional();

export const progressEventSchema = z
  .object({
    action: nullableOptionalString,
    event_type: z.string(),
    extra_info: nullableOptionalString,
    frame_current: nullableOptionalNumber,
    frame_total: nullableOptionalNumber,
    progress: z.number().min(0).max(1),
    step: nullableOptionalNumber,
  })
  .strict();

export type ProgressEvent = z.infer<typeof progressEventSchema>;

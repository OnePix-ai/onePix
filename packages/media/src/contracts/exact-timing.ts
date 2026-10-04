import { z } from "zod";

export interface ExactMediaTiming {
  readonly schema_version: 1;
  readonly stream_index: number;
  readonly time_base?: { readonly numerator: number; readonly denominator: number } | undefined;
  readonly start_ticks?: string | undefined;
  readonly duration_ticks?: string | undefined;
  readonly decoded_frames?: string | undefined;
}

const safeInteger = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const rational = z.object({
  numerator: safeInteger.min(1),
  denominator: safeInteger.min(1),
}).strict();
const positiveTicks = z.string().max(19).refine((value) =>
  /^[1-9][0-9]{0,18}$/u.test(value) && BigInt(value) <= 9223372036854775807n,
  "Expected positive signed-64-bit integer text",
);
const signedTicks = z.string().max(20).refine((value) =>
  /^(?:0|-?[1-9][0-9]{0,18})$/u.test(value) &&
  BigInt(value) >= -9223372036854775808n && BigInt(value) <= 9223372036854775807n,
  "Expected signed-64-bit integer text",
);

export const exactMediaTimingSchema = z.object({
  schema_version: z.literal(1),
  stream_index: safeInteger,
  time_base: rational.readonly().optional(),
  start_ticks: signedTicks.optional(),
  duration_ticks: positiveTicks.optional(),
  decoded_frames: positiveTicks.optional(),
}).strict().superRefine((timing, context) => {
  if ((timing.start_ticks !== undefined || timing.duration_ticks !== undefined) && timing.time_base === undefined) {
    context.addIssue({ code: "custom", message: "Tick evidence requires a time base" });
  }
  if (timing.start_ticks === undefined && timing.duration_ticks === undefined && timing.decoded_frames === undefined) {
    context.addIssue({ code: "custom", message: "Exact timing requires measured evidence" });
  }
}).readonly() satisfies z.ZodType<ExactMediaTiming>;

const sourceRangeSchema = z.object({
  source_in_frame: safeInteger,
  duration_frames: safeInteger.min(1),
  fps: rational.refine(({ numerator, denominator }) =>
    numerator / denominator >= 1 && numerator / denominator <= 120,
    "Frame rate must be between 1 and 120",
  ),
}).strict().refine((range) => Number.isSafeInteger(range.source_in_frame + range.duration_frames),
  "Source frame end must be safe",
);

/** Source frames are relative to normalized source start, not absolute stream PTS. */
export function exactSourceRangeFits(
  rawTiming: ExactMediaTiming,
  rawRange: z.infer<typeof sourceRangeSchema>,
): boolean {
  const timing = exactMediaTimingSchema.parse(rawTiming);
  const range = sourceRangeSchema.parse(rawRange);
  if (timing.duration_ticks === undefined || timing.time_base === undefined) return false;
  const available = BigInt(timing.duration_ticks) * BigInt(timing.time_base.numerator) * BigInt(range.fps.numerator);
  const required = BigInt(range.source_in_frame + range.duration_frames) * BigInt(range.fps.denominator) * BigInt(timing.time_base.denominator);
  return available >= required;
}

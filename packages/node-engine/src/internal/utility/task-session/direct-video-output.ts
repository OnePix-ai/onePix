import { outputSpecSchema } from "@onepix/domain";

/** Intent only. The planning clock is not a measurement of the encoded stream. */
export function directVideoOutput(pipeline: string, input: Record<string, unknown>) {
  if (pipeline !== "image-to-video") return;
  const params = input.parameters;
  const duration = params && typeof params === "object" && "duration" in params ? params.duration : undefined;
  const seconds = typeof duration === "number" && Number.isFinite(duration) && duration > 0 ? duration : undefined;
  const spec = outputSpecSchema.safeParse({
    schema_version:1, width:input.width, height:input.height,
    fps:{numerator:30,denominator:1}, duration_tolerance_frames:0,
    duration_frames:seconds === undefined ? 1 : Math.max(1,Math.round(seconds*30)),
  });
  if (!spec.success) return;
  return {width:spec.data.width,height:spec.data.height,
    ...(seconds === undefined ? {} : {duration_seconds:seconds,duration_frames:spec.data.duration_frames})};
}

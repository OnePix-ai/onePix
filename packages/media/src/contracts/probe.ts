import { z } from "zod";

import { mediaLimits } from "./policy.js";

const finitePositiveInteger = z.number().int().positive();

export function roundProbeDuration(duration: number): number {
  if (!Number.isFinite(duration) || duration === 0) {
    return duration;
  }

  const negative = duration < 0;
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setFloat64(0, Math.abs(duration), false);
  const bits = view.getBigUint64(0, false);
  // Round the exact IEEE-754 fraction to milliseconds with Python's ties-to-even rule.
  const exponentBits = Number((bits >> 52n) & 0x7ffn);
  const fraction = bits & ((1n << 52n) - 1n);
  const significand = exponentBits === 0 ? fraction : (1n << 52n) | fraction;
  const binaryExponent = exponentBits === 0 ? -1074 : exponentBits - 1023 - 52;
  const scaledNumerator = significand * 1_000n;

  let roundedMilliseconds: bigint;
  if (binaryExponent >= 0) {
    roundedMilliseconds = scaledNumerator << BigInt(binaryExponent);
  } else {
    const denominator = 1n << BigInt(-binaryExponent);
    const quotient = scaledNumerator / denominator;
    const remainder = scaledNumerator % denominator;
    const aboveHalf = remainder * 2n > denominator;
    const exactHalf = remainder * 2n === denominator;
    roundedMilliseconds =
      quotient + (aboveHalf || (exactHalf && quotient % 2n !== 0n) ? 1n : 0n);
  }

  const rounded = Number(roundedMilliseconds) / 1_000;
  if (!Number.isFinite(rounded)) {
    return duration;
  }
  return negative ? -rounded : rounded;
}

export const normalizedAudioStreamSchema = z
  .object({
    channels: finitePositiveInteger,
    codec_name: z.string().min(1),
    codec_type: z.literal("audio"),
    sample_rate: finitePositiveInteger,
  })
  .strict();

export const normalizedVideoStreamSchema = z
  .object({
    codec_name: z.string().min(1),
    codec_type: z.literal("video"),
    height: finitePositiveInteger,
    pixel_format: z.string().min(1).optional(),
    r_frame_rate: z.string().min(1).optional(),
    width: finitePositiveInteger,
  })
  .strict();

const probeShape = z
  .object({
    format: z
      .object({
        duration: z.number().finite().nonnegative(),
        format_name: z.string().min(1),
      })
      .strict(),
    streams: z.array(z.union([normalizedAudioStreamSchema, normalizedVideoStreamSchema])),
  })
  .strict();

function probeSchema(maxPixels: number) {
  return probeShape.superRefine((probe, context) => {
    let videoCount = 0;
    let sawVideo = false;
    if (roundProbeDuration(probe.format.duration) !== probe.format.duration) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Probe duration must be normalized to milliseconds",
        path: ["format", "duration"],
      });
    }
    for (const [index, stream] of probe.streams.entries()) {
      if (stream.codec_type === "audio") {
        if (sawVideo) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Probe streams must be ordered by codec type",
            path: ["streams", index],
          });
        }
        continue;
      }
      sawVideo = true;
      videoCount += 1;
      if (stream.width * stream.height > maxPixels) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Video pixels exceed the media-resources media limit",
          path: ["streams", index, "width"],
        });
      }
    }
    if (videoCount > 1) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Probe evidence must contain at most one primary video stream",
        path: ["streams"],
      });
    }
  });
}

export const normalizedProbeSchema = probeSchema(mediaLimits.maxCanvasPixels);
export const providerOutputProbeSchema = probeSchema(mediaLimits.maxProviderOutputPixels);

export type NormalizedAudioStream = z.infer<typeof normalizedAudioStreamSchema>;
export type NormalizedVideoStream = z.infer<typeof normalizedVideoStreamSchema>;
export type NormalizedProbe = z.infer<typeof normalizedProbeSchema>;

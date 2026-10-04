import { z } from "zod";

import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";

import {
  canonicalVideo,
  canonicalVideoSchema,
  mediaJobSchema,
  type IntendedArtifact,
  type MediaJob,
} from "../contracts/media-job.js";

type MediaReference = z.input<typeof artifactRefSchema> | z.input<typeof resourceRefSchema>;

export interface SegmentPlanInput {
  readonly duration: number;
  readonly frameRate?: number;
  readonly height?: number;
  readonly output: IntendedArtifact;
  readonly speech?: MediaReference;
  readonly visual?: MediaReference;
  readonly width?: number;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

export function planSegment(input: SegmentPlanInput): Extract<MediaJob, { readonly kind: "segment" }> {
  const duration = z.number().positive().parse(input.duration);
  const video = canonicalVideoSchema.parse({
    ...canonicalVideo,
    frameRate: input.frameRate ?? canonicalVideo.frameRate,
  });
  const requestedFrames = duration * video.frameRate;
  // Keep all narration, padding audio to the same whole-frame boundary as video.
  // Account only for floating-point multiplication noise at an exact boundary.
  const roundingNoise = Number.EPSILON * Math.max(1, requestedFrames) * 4;
  const frameCount = Math.max(1, Math.ceil(requestedFrames - roundingNoise));
  const duration_ms = Math.round(frameCount / video.frameRate * 1_000);
  return deepFreeze(
    mediaJobSchema.parse({
      audio_channels: 1,
      duration_ms,
      height: input.height ?? 360,
      kind: "segment",
      operation: "encode_segment",
      output: input.output,
      ...(input.speech === undefined ? {} : { speech: input.speech }),
      video,
      ...(input.visual === undefined ? {} : { visual: input.visual }),
      width: input.width ?? 640,
    }),
  ) as Extract<MediaJob, { readonly kind: "segment" }>;
}

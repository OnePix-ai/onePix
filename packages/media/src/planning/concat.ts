import { z } from "zod";

import { artifactRefSchema } from "@onepix/domain";

import {
  canonicalVideo,
  deriveConcatPolicy,
  mediaJobSchema,
  type IntendedArtifact,
  type MediaJob,
} from "../contracts/media-job.js";
import type { NormalizedProbe } from "../contracts/probe.js";

export interface ConcatPlanInput {
  readonly frameRate?: number;
  readonly output: IntendedArtifact;
  readonly segments: readonly {
    readonly artifact: z.input<typeof artifactRefSchema>;
    readonly probe: NormalizedProbe;
  }[];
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

export function planConcat(input: ConcatPlanInput): Extract<MediaJob, { readonly kind: "concat" }> {
  const { audio_channels, duration_ms, height, operation, width } =
    deriveConcatPolicy(input.segments, input.frameRate);
  return deepFreeze(
    mediaJobSchema.parse({
      audio_channels,
      duration_ms,
      height,
      kind: "concat",
      operation,
      output: input.output,
      segments: input.segments,
      verification: "reprobe_segments_and_match",
      video: { ...canonicalVideo, frameRate: input.frameRate ?? canonicalVideo.frameRate },
      width,
    }),
  ) as Extract<MediaJob, { readonly kind: "concat" }>;
}

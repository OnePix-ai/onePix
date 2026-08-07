import { z } from "zod";

import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";

import { mediaJobSchema, type IntendedArtifact, type MediaJob } from "../contracts/media-job.js";
import type { NormalizedProbe } from "../contracts/probe.js";

type MediaReference = z.input<typeof artifactRefSchema> | z.input<typeof resourceRefSchema>;

export interface BgmPlanInput {
  readonly mode: "loop" | "none" | "truncate";
  readonly music?: MediaReference;
  readonly musicVolume: number;
  readonly output: IntendedArtifact;
  readonly video: z.input<typeof artifactRefSchema>;
  readonly videoProbe: NormalizedProbe;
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

export function planBgm(input: BgmPlanInput): Extract<MediaJob, { readonly kind: "mixBgm" }> {
  const timeline_ms = Math.round(input.videoProbe.format.duration * 1_000);
  const inputAudioChannels = input.videoProbe.streams.some(
    (stream) => stream.codec_type === "audio" && stream.channels > 1,
  )
    ? 2
    : 1;
  const operation =
    input.mode === "none"
      ? "preserve_video_audio"
      : input.mode === "truncate"
        ? "mix_once_apad_trim"
        : "mix_loop_trim";
  return deepFreeze(
    mediaJobSchema.parse({
      audio_channels: input.mode === "none" ? inputAudioChannels : 2,
      kind: "mixBgm",
      ...(input.music === undefined ? {} : { music: input.music }),
      music_volume: input.musicVolume,
      operation,
      output: input.output,
      timeline_ms,
      video: input.video,
      video_probe: input.videoProbe,
      verification: "reprobe_video_and_match",
    }),
  ) as Extract<MediaJob, { readonly kind: "mixBgm" }>;
}

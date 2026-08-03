import type { ArtifactRef } from "@onepix/domain";

import {
  canonicalNarrationAudio,
  deriveAudioConcatDuration,
  mediaJobSchema,
  type IntendedArtifact,
  type MediaJob,
} from "../contracts/media-job.js";
import type { NormalizedProbe } from "../contracts/probe.js";

export interface AudioConcatPlanInput {
  readonly inputs: readonly {
    readonly artifact: ArtifactRef;
    readonly probe: NormalizedProbe;
  }[];
  readonly output: IntendedArtifact;
}

export function planAudioConcat(
  input: AudioConcatPlanInput,
): Extract<MediaJob, { readonly kind: "concatAudio" }> {
  return Object.freeze(mediaJobSchema.parse({
    audio: canonicalNarrationAudio,
    duration_ms: deriveAudioConcatDuration(input.inputs),
    inputs: input.inputs,
    kind: "concatAudio",
    operation: "normalize_and_concat",
    output: input.output,
    verification: "reprobe_audio_inputs_and_match",
  })) as Extract<MediaJob, { readonly kind: "concatAudio" }>;
}

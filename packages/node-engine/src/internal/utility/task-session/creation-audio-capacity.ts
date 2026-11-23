import { compositionInputsFit, compositionLimits } from "@onepix/media";
import type { VideoCreationDocumentV2 } from "@onepix/domain";

/** Use the compositor's existing capacity before accepting an Agent audio revision. */
export function assertCreationAudioCapacity(before: VideoCreationDocumentV2, after: VideoCreationDocumentV2) {
  const previous = before.audio_tracks.flatMap(track => track.clips);
  const proposed = after.audio_tracks.flatMap(track => track.clips);
  if (proposed.length > compositionLimits.maxAudioClips && proposed.length > previous.length) {
    throw Error("creation_audio_clip_capacity");
  }

  const originalPointCounts = new Map(previous.map(clip => [clip.id, clip.gain_envelope?.length ?? 0]));
  if (proposed.some(clip => {
    const points = clip.gain_envelope?.length ?? 0;
    return points > compositionLimits.maxEnvelopePoints && points > (originalPointCounts.get(clip.id) ?? 0);
  })) throw Error("creation_audio_envelope_capacity");

  const key = (ref: { id: string; revision: number }) => JSON.stringify([ref.id, ref.revision]);
  const oldAudio = new Set(previous.map(clip => key(clip.artifact)));
  const newAudio = new Set(proposed.map(clip => key(clip.artifact)));
  if (newAudio.size > oldAudio.size && !compositionInputsFit(0, newAudio.size, 0)) {
    throw Error("creation_audio_source_capacity");
  }

  // Hold the visual graph fixed when checking whether the audio edit adds a source.
  const visuals = after.timeline.clips.map(clip => key(clip.artifact));
  const previousSources = new Set([...visuals, ...oldAudio]).size;
  const proposedSources = new Set([...visuals, ...newAudio]).size;
  if (proposedSources > compositionLimits.maxSources && proposedSources > previousSources) {
    throw Error("creation_audio_source_capacity");
  }
}

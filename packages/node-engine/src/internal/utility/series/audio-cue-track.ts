import { seriesAudioCueTrackId, type SeriesAudioCue } from "@onepix/application";
import type { CreationAudioTrack } from "@onepix/domain";

export function seriesAudioCueTrack(cue: SeriesAudioCue & { source: NonNullable<SeriesAudioCue["source"]> }): CreationAudioTrack {
  const id = seriesAudioCueTrackId(cue.id);
  return {
    id, role: cue.role, locked: false,
    clips: [{
      id, artifact: {id:cue.source.id,revision:cue.source.revision}, start_frame: cue.start_frame, duration_frames: cue.duration_frames,
      source_in_frame: cue.source_in_frame ?? 0, gain: cue.gain ?? 1,
      ...(cue.fade_in_frames !== undefined ? { fade_in_frames: cue.fade_in_frames } : {}),
      ...(cue.fade_out_frames !== undefined ? { fade_out_frames: cue.fade_out_frames } : {}),
    }],
  };
}

import { canonicalCreationValue, seriesAudioCueTrackId, seriesProductionInputSchema, type SeriesAudioCue } from "@onepix/application";
import type { CreationAdmissionV2 } from "@onepix/agent-contracts";
import { videoCreationDocumentSchema, type CreationAudioTrack, type CreationDocumentV2, type ResourceRef, type SeriesEpisodeAudioGap, type VideoCreationDocumentV2 } from "@onepix/domain";
import type { ShortDramaPipelineOutputV1 } from "@onepix/pipelines";
import { seriesAudioCueTrack } from "./audio-cue-track.js";

type Artifacts = readonly CreationDocumentV2["artifacts"][number][];
type PublishedEpisode = { document?: VideoCreationDocumentV2; hasAudio: boolean; admitted?: VideoCreationDocumentV2; acceptedLocalRepair?: boolean };
const same = (left: unknown, right: unknown) => canonicalCreationValue(left) === canonicalCreationValue(right);

export function approvedEpisodeInput(root: CreationAdmissionV2, episodeId: string) {
  if ("kind" in root.request || root.request.pipeline_id !== "series-production") return undefined;
  return seriesProductionInputSchema.parse(root.request.input).episodes.find(episode => episode.episode_id === episodeId);
}

function repairedCueMatches(cue: SeriesAudioCue, track: CreationAudioTrack, document: VideoCreationDocumentV2) {
  const clip = track.clips[0];
  if (track.clips.length !== 1 || !clip || !document.artifacts.some(item => item.kind === "audio" &&
    item.id === clip.artifact.id && item.revision === clip.artifact.revision && item.content.kind === "audio" && item.digest === item.content.digest)) return false;
  const expected = seriesAudioCueTrack({ ...cue, source: clip.artifact });
  return same({ ...track, id: expected.id, locked: expected.locked, clips: [{ ...clip, id: expected.id }] }, expected);
}

function hasAcceptedRepair(cue: SeriesAudioCue, cues: readonly SeriesAudioCue[], published: PublishedEpisode | undefined) {
  const document = published?.document;
  if (!published?.acceptedLocalRepair || !document) return false;
  const id = seriesAudioCueTrackId(cue.id), named = document.audio_tracks.find(track => track.id === id);
  if (named) return named.clips[0]?.id === id && repairedCueMatches(cue, named, document);
  const matches = document.audio_tracks.filter(track => repairedCueMatches(cue, track, document));
  const [track] = matches;
  // Use an unnamed clip only when no other approved cue can claim it.
  return matches.length === 1 && track !== undefined && !cues.some(other => other.id !== cue.id &&
    (track.id === seriesAudioCueTrackId(other.id) || repairedCueMatches(other, track, document)));
}

export function inspectSeriesEpisodeAudio(cues: readonly SeriesAudioCue[], rootArtifacts: Artifacts, published?: PublishedEpisode): SeriesEpisodeAudioGap[] {
  const gaps: SeriesEpisodeAudioGap[] = [];
  for (const cue of cues) {
    const { source } = cue;
    const gap = (reason: SeriesEpisodeAudioGap["reason"]) => gaps.push({ cue_id: cue.id, role: cue.role, reason });
    if (!source) {
      if (!hasAcceptedRepair(cue, cues, published)) gap("source_required");
      else if (!published?.hasAudio) gap("final_audio_missing");
      continue;
    }
    const originals = source.episode_version ? published?.admitted?.artifacts ?? [] : rootArtifacts;
    const original = originals.find(item => item.id === source.id && item.revision === source.revision && item.kind === "audio");
    if (!original) { gap("source_unavailable"); continue; }
    if (!published) { gap("episode_output_missing"); continue; }
    const id = seriesAudioCueTrackId(cue.id);
    if (published.admitted && !published.admitted.audio_tracks.some(track => track.id === id)) {
      gap("source_unavailable"); continue;
    }
    const actual = published.document?.audio_tracks.find(track => track.id === id);
    const content = published.document?.artifacts.find(item => item.id === source.id && item.revision === source.revision);
    const expected = seriesAudioCueTrack({ ...cue, source });
    if (!actual || !same({ ...actual, locked: expected.locked }, expected) || !same(content, original)) {
      gap("cue_mismatch"); continue;
    }
    if (!published.hasAudio) gap("final_audio_missing");
  }
  return gaps;
}

/** The caller verifies native terminal publication before providing its exact work reference and probe. */
export async function readDramaEpisodeAudioGaps(options: {
  cues: readonly SeriesAudioCue[]; root: CreationAdmissionV2; child: CreationAdmissionV2;
  output: ShortDramaPipelineOutputV1;
  read(reference: ResourceRef, signal: AbortSignal): Promise<unknown>;
}, signal: AbortSignal) {
  const { cues, root, child, output } = options;
  if (!cues.length) return [];
  if (!cues.some(cue => cue.source)) return inspectSeriesEpisodeAudio(cues, root.document.artifacts);
  if (output.task_id !== child.task_id || output.work.task_id !== child.task_id || child.document.work_kind !== "video") {
    throw Error("series_audio_delivery_original_child");
  }
  const document = videoCreationDocumentSchema.parse(await options.read(output.work, signal));
  // A retained export carries its source film's exact work rather than a newly authored child plan.
  const retained = !("kind" in child.request) && typeof child.request.input === "object" && child.request.input !== null && "retained_export" in child.request.input;
  return inspectSeriesEpisodeAudio(cues, root.document.artifacts, { document, hasAudio: output.media_summary.streams.some(stream => stream.codec_type === "audio"),
    ...(!retained || cues.some(cue => cue.source?.episode_version) ? { admitted: child.document } : {}) });
}

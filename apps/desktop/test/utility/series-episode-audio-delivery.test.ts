import { expect, it } from "vitest";
import type { SeriesAudioCue } from "@onepix/application";
import type { CreationAdmissionV2 } from "@onepix/agent-contracts";
import type { ShortDramaPipelineOutputV1 } from "@onepix/pipelines";
import { artifactRefSchema, videoCreationDocumentSchema } from "@onepix/domain";
import { inspectSeriesEpisodeAudio, readDramaEpisodeAudioGaps } from "../../../../packages/node-engine/src/internal/utility/series/episode-audio-delivery.js";

const source = { id: "selected_audio", revision: 3 };
const rootAudio = { ...source, kind: "audio" as const, digest: "a".repeat(64), dependencies: [], content: artifactRefSchema.parse({
  schema_version: 1, task_id: "task_series_audio", id: `art_${"a".repeat(26)}`, kind: "audio", digest: "a".repeat(64),
}) };
const cue: SeriesAudioCue = { id: "start", role: "effect", description: "Starting whistle", source, start_frame: 24, duration_frames: 12,
  source_in_frame: 2, gain: 0.8, fade_out_frames: 3 };

function work() {
  return videoCreationDocumentSchema.parse({ schema_version: 2, work_kind: "video", id: "episode_work", revision: 0,
    brief: { title: "Race", objective: "Start the race", language: "en", output: { schema_version: 1, width: 720, height: 1280,
      fps: { numerator: 30, denominator: 1 }, duration_frames: 144, duration_tolerance_frames: 0 } },
    resource_bindings: [], artifacts: [rootAudio], shots: [], timeline: { clips: [] },
    audio_tracks: [{ id: "series_audio_start", role: "effect", locked: false, clips: [{ id: "series_audio_start", artifact: source,
      start_frame: 24, duration_frames: 12, source_in_frame: 2, gain: 0.8, fade_out_frames: 3 }] }],
  });
}

it("requires the exact authored source, timing and final audio stream for an episode cue", () => {
  const document = work();
  expect(inspectSeriesEpisodeAudio([cue], [rootAudio], { document, hasAudio: true })).toEqual([]);
  expect(inspectSeriesEpisodeAudio([cue], [rootAudio], { document, hasAudio: false })).toEqual([
    { cue_id: "start", role: "effect", reason: "final_audio_missing" },
  ]);
  const shifted = work();
  shifted.audio_tracks[0]!.clips[0]!.start_frame++;
  expect(inspectSeriesEpisodeAudio([cue], [rootAudio], { document: shifted, hasAudio: true })).toMatchObject([{ reason: "cue_mismatch" }]);
  const different = work();
  const differentDigest = "b".repeat(64);
  different.artifacts[0] = { ...rootAudio, digest: differentDigest, content: { ...rootAudio.content, digest: differentDigest } };
  expect(inspectSeriesEpisodeAudio([cue], [rootAudio], { document: different, hasAudio: true })).toMatchObject([{ reason: "cue_mismatch" }]);
});

it("reports source and output gaps independently and keeps unrequested audio optional", () => {
  const { source: _source, ...unsourced } = cue;
  expect(inspectSeriesEpisodeAudio([unsourced], [], { document: work(), hasAudio: true })).toMatchObject([{ reason: "source_required" }]);
  expect(inspectSeriesEpisodeAudio([cue], [], { document: work(), hasAudio: true })).toMatchObject([{ reason: "source_unavailable" }]);
  expect(inspectSeriesEpisodeAudio([cue], [rootAudio])).toMatchObject([{ reason: "episode_output_missing" }]);
  const unmaterialized = work();
  unmaterialized.audio_tracks = [];
  expect(inspectSeriesEpisodeAudio([cue], [rootAudio], { document: work(), admitted: unmaterialized, hasAudio: true })).toMatchObject([{ reason: "source_unavailable" }]);
  expect(inspectSeriesEpisodeAudio([], [])).toEqual([]);
});

it("checks inherited soundtrack bytes against the admitted child instead of the root's audio inventory", () => {
  const inherited: SeriesAudioCue = { ...cue, source: { ...source, episode_version: {
    task_id: "task_earlier_edit", work: {id: "edited", revision: 2, digest: "d".repeat(64)},
  }}};
  const documented = work();
  expect(inspectSeriesEpisodeAudio([inherited], [], {document: documented, admitted: work(), hasAudio: true})).toEqual([]);
  expect(inspectSeriesEpisodeAudio([inherited], [rootAudio], {document: documented, hasAudio: true}))
    .toMatchObject([{reason:"source_unavailable"}]);
  documented.artifacts[0] = {...rootAudio, digest:"b".repeat(64), content:{...rootAudio.content,digest:"b".repeat(64)}};
  expect(inspectSeriesEpisodeAudio([inherited], [], {document: documented, admitted: work(), hasAudio: true}))
    .toMatchObject([{reason:"cue_mismatch"}]);
});

it("verifies an inherited track in a retained export against the admitted episode", async () => {
  const inherited: SeriesAudioCue = { ...cue, source: { ...source, episode_version: {
    task_id: "task_earlier_edit", work: {id: "edited", revision: 2, digest: "d".repeat(64)},
  }}};
  const document = work();
  const root = {document: {artifacts: []}} as unknown as CreationAdmissionV2;
  const child = {task_id: "task_current_episode", document, request: {input: {retained_export: {}}}} as unknown as CreationAdmissionV2;
  const output = {
    task_id: child.task_id, work: {task_id: child.task_id}, media_summary: {streams: [{codec_type: "audio"}]},
  } as unknown as ShortDramaPipelineOutputV1;
  const signal = new AbortController().signal;
  await expect(readDramaEpisodeAudioGaps({cues: [inherited], root, child, output, read: async () => document}, signal)).resolves.toEqual([]);
});

it("does not assign one unnamed accepted clip to multiple unsourced cues", () => {
  const { source: _source, ...unsourced } = cue;
  const document = work();
  document.audio_tracks[0]!.id = "effects";
  const published = { document, hasAudio: true, acceptedLocalRepair: true };
  expect(inspectSeriesEpisodeAudio([unsourced, { ...unsourced, id: "second" }], [], published)).toEqual([
    { cue_id: "start", role: "effect", reason: "source_required" },
    { cue_id: "second", role: "effect", reason: "source_required" },
  ]);
  expect(inspectSeriesEpisodeAudio([unsourced], [], published)).toEqual([]);
  expect(inspectSeriesEpisodeAudio([unsourced], [], { ...published, hasAudio: false })).toMatchObject([{ reason: "final_audio_missing" }]);
});

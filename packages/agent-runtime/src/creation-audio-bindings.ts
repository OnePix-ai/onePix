import { z } from "zod";
import type { CreationTurnV2 } from "@onepix/agent-contracts";
import { creationAudioLockConflicts, creationAudioTrackSchema, type SeriesCreationDocumentV2, type VideoCreationDocumentV2 } from "@onepix/domain";

type WorkAudio = Extract<VideoCreationDocumentV2["artifacts"][number], { kind: "audio" }>;
export type AudioSources = ReadonlyMap<string, WorkAudio>;

/** Only current work revisions and native materializations from this turn may be selected. */
export function creationAudioSources(turn: CreationTurnV2): AudioSources {
  const sources = new Map<string, WorkAudio>();
  if (turn.document.work_kind !== "video" && turn.document.work_kind !== "series") return sources;
  if (turn.document.work_kind === "series" && turn.execution_policy.mode === "plan_review" &&
    turn.execution_policy.approved_plan_revision !== null) return sources;
  const audio = turn.document.artifacts.filter((row): row is WorkAudio => row.kind === "audio");
  if (turn.document.work_kind === "video") {
    for (const artifact of audio) sources.set(`work:${artifact.revision}:${artifact.id}`, artifact);
  }
  for (const file of turn.file_references ?? []) {
    const { reference, media } = file;
    if (reference.kind !== "audio" || media?.artifact.kind !== "audio" || reference.scope.kind !== turn.scope ||
        (reference.scope.kind === "project" && reference.scope.project_id !== turn.project_id)) continue;
    const content = media.artifact;
    const matches = audio.filter(row => row.content.id === content.id && row.content.task_id === content.task_id && row.digest === content.digest);
    // Distinct work aliases can carry different dependencies. Their individual work handles remain available.
    if (matches.length > 1 || !matches.length && turn.document.artifacts.some(row => row.id === reference.id)) continue;
    const artifact = matches[0] ?? { id: reference.id, revision: 0, kind: "audio", digest: content.digest, content, dependencies: [] };
    sources.set(reference.id, artifact);
  }
  return sources;
}

export const seriesAudioBindingsSchema = z.array(z.string().min(1).max(128)).min(1).max(24);

export function compileSeriesAudioBindings(document: SeriesCreationDocumentV2, raw: unknown, sources: AudioSources): SeriesCreationDocumentV2 {
  const bindings = seriesAudioBindingsSchema.parse(raw);
  const artifacts = [...document.artifacts];
  for (const [index, source] of bindings.entries()) {
    const artifact = sources.get(source);
    if (!artifact) throw new z.ZodError([{ code: "custom", path: ["document", "bind_audio_sources", index], message: "Select an available audio file" }]);
    if (!artifacts.some(row => row.id === artifact.id && row.revision === artifact.revision)) artifacts.push(artifact);
  }
  if (artifacts.length === document.artifacts.length) {
    throw new z.ZodError([{ code: "custom", path: ["document", "bind_audio_sources"], message: "Selected audio files are already bound" }]);
  }
  return { ...document, revision: document.revision + 1, artifacts };
}

export function audioBindingsSchema() {
  const track = creationAudioTrackSchema.shape;
  const clip = track.clips.element.omit({ artifact: true }).extend({ source: z.string().min(1) });
  return z.array(z.object({ id: track.id, role: track.role, clips: z.array(clip).min(1) }).strict()).min(1);
}

function invalidBinding(path: (number | string)[], message: string): never {
  throw new z.ZodError([{ code: "custom", path: ["document", "bind_audio_tracks", ...path], message }]);
}

export function compileAudioBindings(document: VideoCreationDocumentV2, raw: unknown, sources: AudioSources): VideoCreationDocumentV2 {
  const bindings = audioBindingsSchema().parse(raw);
  const artifacts = [...document.artifacts];
  const tracks = new Map(document.audio_tracks.map(track => [track.id, track]));
  const edited = new Set<string>();
  for (const [index, binding] of bindings.entries()) {
    const original = tracks.get(binding.id);
    if (edited.has(binding.id) || original && original.role !== binding.role) invalidBinding([index, "id"], "Track identity or role conflict");
    edited.add(binding.id);
    const clips = new Map(original?.clips.map(clip => [clip.id, clip]));
    const bound = new Set<string>();
    for (const [clipIndex, { source, ...clip }] of binding.clips.entries()) {
      if (bound.has(clip.id)) invalidBinding([index, "clips", clipIndex, "id"], "Duplicate clip binding");
      bound.add(clip.id);
      const artifact = sources.get(source);
      if (!artifact) invalidBinding([index, "clips", clipIndex, "source"], "Select an available audio source");
      if (!artifacts.some(row => row.id === artifact.id && row.revision === artifact.revision)) artifacts.push(artifact);
      clips.set(clip.id, { ...clip, artifact: { id: artifact.id, revision: artifact.revision } });
    }
    tracks.set(binding.id, { ...original, id: binding.id, role: binding.role, locked: original?.locked ?? false,
      clips: [...clips.values()].sort((left, right) => left.start_frame - right.start_frame) });
  }
  const next = { ...document, revision: document.revision + 1, artifacts, audio_tracks: [...tracks.values()] };
  if (creationAudioLockConflicts(document, next).length) invalidBinding([], "Protected audio would change");
  return next;
}

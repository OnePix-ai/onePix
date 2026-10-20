import type { StandardInputV2 } from "@onepix/application";
import type { ArtifactRef, VideoCreationDocumentV2, OutputSpecV1, ResourceRef } from "@onepix/domain";
import { compositionLimits, type NormalizedProbe } from "@onepix/media";
import type { FullPipelineCompositionPort } from "./full-pipeline-composition.js";
export async function materializePipelineMusic(context: { task_id: string; input: { bgm: StandardInputV2["bgm"] } }, pipeline_id: "standard" | "asset-based", port: FullPipelineCompositionPort | undefined, signal: AbortSignal) {
  const bgm = context.input.bgm;
  if (bgm.mode === "none") return undefined;
  if (!bgm.music || !port?.materialize) throw Error("Original music materialization is unavailable");
  const source = await port.materialize({ task_id: context.task_id, pipeline_id, context, kind: "audio", source: { kind: "task-resource", ref: bgm.music } }, signal);
  if (source.artifact.kind !== "audio" || source.artifact.task_id !== context.task_id || !source.probe?.streams.some(stream => stream.codec_type === "audio") || source.probe.format.duration <= 0) throw Error("Original music audio evidence is invalid");
  return { artifact: source.artifact, path: source.path, size_bytes: source.size, probe: source.probe, source_receipt: source.source_receipt, frame_index: null, operation: "music" as const };
}
export function authoredMusic(bgm: StandardInputV2["bgm"], output: OutputSpecV1, inventory: readonly { operation: string; artifact: ArtifactRef; probe?: NormalizedProbe | undefined; source_receipt?: ResourceRef | undefined }[]) {
  const items = inventory.filter(item => item.operation === "music");
  if (bgm.mode === "none") { if (items.length) throw Error("Unselected music inventory"); return { artifacts: [], tracks: [] }; }
  const item = items[0];
  if (items.length !== 1 || !item?.source_receipt || !item.probe?.streams.some(stream => stream.codec_type === "audio") || item.artifact.kind !== "audio") throw Error("Original music evidence missing");
  const duration = Math.floor(item.probe.format.duration * output.fps.numerator / output.fps.denominator);
  if (duration < 1) throw Error("Music is shorter than one authored frame");
  const ref = { id: "music", revision: 0 }, clips: VideoCreationDocumentV2["audio_tracks"][number]["clips"] = [];
  for (let start = 0; start < output.duration_frames; start += duration) {
    if (clips.length >= compositionLimits.maxAudioClips) throw Error("Music looping exceeds finite composition capacity");
    clips.push({ id: `music_${clips.length}`, artifact: ref, start_frame: start, duration_frames: Math.min(duration, output.duration_frames - start), source_in_frame: 0, gain: bgm.volume });
    if (bgm.mode === "truncate") break;
  }
  return { artifacts: [{ ...ref, kind: "audio" as const, digest: item.artifact.digest, dependencies: [], content: item.artifact }], tracks: [{ id: "music", role: "music" as const, locked: true, clips }] };
}

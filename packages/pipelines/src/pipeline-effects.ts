import { canonicalCreationValue, type PipelineAuthoring } from "@onepix/application";
import type { ArtifactRef, VideoCreationDocumentV2, OutputSpecV1, ResourceRef } from "@onepix/domain";
import type { NormalizedProbe } from "@onepix/media";
import type { FullPipelineCompositionPort } from "./full-pipeline-composition.js";
type Inventory = { readonly operation: string; readonly artifact: ArtifactRef; readonly probe?: NormalizedProbe | undefined; readonly source_receipt?: ResourceRef | undefined; readonly effect_source?: ResourceRef | undefined };
export function selectedEffectSources(authoring?: PipelineAuthoring) {
  const selected = new Map<string, ResourceRef>();
  for (const track of authoring?.effect_tracks ?? []) for (const clip of track.clips) selected.set(canonicalCreationValue(clip.source), clip.source);
  return [...selected.values()];
}
export async function materializePipelineEffects(context: { task_id: string; input: { authoring?: PipelineAuthoring | undefined } }, pipeline_id: "standard" | "asset-based", port: FullPipelineCompositionPort | undefined, signal: AbortSignal) {
  const inventory = [];
  for (const ref of selectedEffectSources(context.input.authoring)) {
    if (!port?.materialize) throw Error("Original effect materialization is unavailable");
    const source = await port.materialize({ task_id: context.task_id, pipeline_id, context, kind: "audio", source: { kind: "task-resource", ref } }, signal);
    if (source.artifact.kind !== "audio" || source.artifact.task_id !== context.task_id || !source.probe?.streams.some(stream => stream.codec_type === "audio")) throw Error("Original effect audio evidence is invalid");
    inventory.push({ operation: "effect" as const, frame_index: null, artifact: source.artifact, path: source.path, size_bytes: source.size, probe: source.probe, source_receipt: source.source_receipt, effect_source: ref });
  }
  return inventory;
}
export function authoredEffects(authoring: PipelineAuthoring | undefined, output: OutputSpecV1, inventory: readonly Inventory[]) {
  const items = inventory.filter(item => item.operation === "effect"), sources = selectedEffectSources(authoring);
  if (items.length !== sources.length) throw Error("Effect source inventory does not match authored inputs");
  const artifacts: VideoCreationDocumentV2["artifacts"] = [];
  const selected = new Map<string, { ref: { id: string; revision: number }; frames: number }>();
  for (const [index, source] of sources.entries()) {
    const matches = items.filter(item => canonicalCreationValue(item.effect_source) === canonicalCreationValue(source));
    const item = matches[0];
    if (matches.length !== 1 || !item?.source_receipt || item.artifact.kind !== "audio" || !item.probe?.streams.some(stream => stream.codec_type === "audio")) throw Error("Effect requires exact original measured audio");
    const ref = { id: `effect_source_${index}`, revision: 0 };
    artifacts.push({ ...ref, kind: "audio", digest: item.artifact.digest, content: item.artifact, dependencies: [] });
    selected.set(canonicalCreationValue(source), { ref, frames: Math.floor(item.probe.format.duration * output.fps.numerator / output.fps.denominator) });
  }
  const tracks: VideoCreationDocumentV2["audio_tracks"] = (authoring?.effect_tracks ?? []).map(track => ({ id: track.id, role: "effect", locked: track.locked, clips: track.clips.map(clip => {
    const source = selected.get(canonicalCreationValue(clip.source))!;
    if (clip.source_in_frame + clip.duration_frames > source.frames || clip.start_frame + clip.duration_frames > output.duration_frames) throw Error("Effect trim exceeds its original source or output clock");
    return { id: clip.id, artifact: source.ref, start_frame: clip.start_frame, duration_frames: clip.duration_frames, source_in_frame: clip.source_in_frame, gain: clip.gain };
  }) }));
  return { artifacts, tracks };
}

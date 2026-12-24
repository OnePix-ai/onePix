import { requireVideoCreationDocument } from "@onepix/domain";
import { frameCutOutputSchema, creationCompositionOutputSchema } from "@onepix/pipelines/creation-composition";
import { audioTranscriptionInputSchema } from "@onepix/application";
import { canonicalJson } from "@onepix/agent-planning";
import { createHash } from "node:crypto";
import { artifactRefSchema, creationDocumentSchema, type ArtifactRef, type CreationDocumentV2 } from "@onepix/domain";
import { normalizedProbeSchema, type NormalizedProbe } from "@onepix/media";
import { shortDramaPipelineOutputSchema,audioTranscriptionOutputSchema, standardOutputSchema, assetBasedOutputSchema, digitalHumanOutputSchema, imageToVideoOutputSchema, actionTransferOutputSchema } from "@onepix/pipelines/composition-sources";
/** Decode only a real terminal pipeline output. Never derive an ArtifactRef from a path. */
export function completedCreationVideo(pipeline: string, raw: unknown): {
  ref: ArtifactRef;
  probe: NormalizedProbe;
  location?: { path: string; size: number };
  stage_preview?: true;
} | undefined {
  if (pipeline === "creation.compose") {
    const cuts = frameCutOutputSchema.safeParse(raw);
    if(cuts.success) {
      const {final_video:ref,probe,byte_count:size}=cuts.data;
      return {ref,probe,location:{path:"media/"+ref.id+".mp4",size}};
    }
    const result = creationCompositionOutputSchema.safeParse(raw);
    const probe = result.success ? normalizedProbeSchema.safeParse(result.data.probe) : undefined;
    return result.success && probe?.success ? {
      ref: result.data.final_video, probe: probe.data,
      ...(result.data.variant.id === "ready_prefix" ? { stage_preview: true } : {}),
    } : undefined;
  }
  if (pipeline === "standard" || pipeline === "asset-based" || pipeline === "short-drama") {
    const result = (pipeline === "standard" ? standardOutputSchema : pipeline==="short-drama"?shortDramaPipelineOutputSchema:assetBasedOutputSchema).safeParse(raw);
    return result.success ? {
      ref: result.data.final_video,
      probe: result.data.media_summary
    } : undefined;
  }
  const schema = pipeline === "digital-human" ? digitalHumanOutputSchema : pipeline === "image-to-video" ? imageToVideoOutputSchema : pipeline === "action-transfer" ? actionTransferOutputSchema : undefined;
  const result = schema?.safeParse(raw);
  return result?.success ? {
    ref: result.data.final_video.artifact,
    probe: result.data.final_video.probe,
    location: { path: result.data.final_video.path, size: result.data.final_video.size },
  } : undefined;
}
export function adoptCompletedVideo(document: import("@onepix/domain").VideoCreationDocumentV2, rawRef: ArtifactRef, rawProbe: unknown): CreationDocumentV2 {
  const ref = artifactRefSchema.parse(rawRef);
  const probe = normalizedProbeSchema.parse(rawProbe);
  if (ref.kind !== "video") throw Error("completed_video_required");
  const video = probe.streams.find(stream => stream.codec_type === "video");
  if (!video) throw Error("completed_video_probe_unavailable");
  const id = `final_${createHash("sha256").update(JSON.stringify(ref)).digest("hex").slice(0, 32)}`;
  const artifact = {
    id,
    revision: 0
  };
  const artifacts = document.artifacts.some(value => value.id === id) ? document.artifacts : [...document.artifacts, {
    ...artifact,
    kind: "video" as const,
    digest: ref.digest,
    content: ref,
    dependencies: []
  }];
  // Rounded probe duration cannot establish a frame-exact editable source range.
  // Keep the editorial timeline; P3 imports clips using an exact decoded-frame probe.
  let brief = document.brief;
  if (!requireVideoCreationDocument(document).shots.length && !requireVideoCreationDocument(document).audio_tracks.length && video.r_frame_rate !== undefined && /^\d+(?:\/\d+)?$/u.test(video.r_frame_rate)) {
    const [numeratorText, denominatorText = "1"] = video.r_frame_rate!.split("/");
    brief = {
      ...brief,
      output: {
        ...brief.output,
        width: video.width,
        height: video.height,
        // With an explicit delivery cadence, the exported rate describes the artifact.
        fps: document.delivery_fps ? brief.output.fps : {
          numerator: Number(numeratorText),
          denominator: Number(denominatorText)
        }
      }
    };
  }
  return creationDocumentSchema.parse({
    ...document,
    brief,
    revision: document.revision + 1,
    artifacts
  });
}

/** The transcription kernel publishes typed inline text, not a video ArtifactRef. */
export function completedCreationTranscription(taskId: string, rawInput: unknown, rawOutput: unknown) {
  const input = audioTranscriptionInputSchema.safeParse(rawInput);
  const output = audioTranscriptionOutputSchema.safeParse(rawOutput);
  if (!input.success || !output.success || output.data.task_id !== taskId || output.data.pipeline.id !== "audio-transcription" || output.data.pipeline.version !== "1.0.0" || canonicalJson(input.data.audio) !== canonicalJson(output.data.audio) || canonicalJson(input.data.selection) !== canonicalJson(output.data.selection)) return undefined;
  return output.data;
}

/** Registered producer inventories are verified as inventories, never mislabeled as final films. */
export function completedCreationArtifacts(pipeline: string, output: unknown): ArtifactRef[] | undefined {
  if(pipeline==="standard"||pipeline==="asset-based"||pipeline==="short-drama"){
    const parsed=(pipeline==="standard"?standardOutputSchema:pipeline==="short-drama"?shortDramaPipelineOutputSchema:assetBasedOutputSchema).safeParse(output);
    if(!parsed.success)return undefined;
    const refs=parsed.data.inventory.map(item=>item.artifact);
    return [parsed.data.final_video,...refs.filter(ref=>ref.id!==parsed.data.final_video.id)];
  }
  const completed=completedCreationVideo(pipeline,output);
  return completed?[completed.ref]:undefined;
}
export function adoptCompletedMedia(document: CreationDocumentV2, refs: readonly ArtifactRef[]): CreationDocumentV2 {
  const artifacts=[...document.artifacts];
  for(const ref of refs){const id=`media_${createHash("sha256").update(JSON.stringify(ref)).digest("hex").slice(0,32)}`;
    if(!artifacts.some(item=>typeof item.content!=="string"&&item.content.id===ref.id&&item.content.task_id===ref.task_id&&item.digest===ref.digest))artifacts.push({id,revision:0,kind:ref.kind,digest:ref.digest,content:ref,dependencies:[]});
  }
  return creationDocumentSchema.parse({...document,artifacts});
}

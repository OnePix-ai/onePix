import { happyWanLocalMedia, isHappyWanSelection } from "./happywan.js";
import { videoSourceRolesForSelection } from "./video-source-media.js";

type Selection = Parameters<typeof isHappyWanSelection>[0];
type MediaKind = "image" | "audio" | "video";
export type VideoSourceImportPurpose = "happywan" | "wan-video" | "seedance-video" | "qwen-vision";

/** Reviewed asset-analysis routes that accept video URLs in their vision API. */
export function supportsQwenVisionVideo(selection?: Selection): boolean {
  if (!selection || selection.workflow_id) return false;
  return selection.provider_id === "dashscope"
    ? ["qwen3.8-max", "qwen3.5-plus-2026-02-15"].includes(selection.model_id)
    : selection.provider_id === "aliyun-token-plan" && [
      "qwen3.6-flash", "qwen3.6-plus", "qwen3.7-plus", "qwen3.8-max", "qwen3.8-flash", "qwen4-max",
    ].includes(selection.model_id);
}

export function videoSourceImportPurpose(selection: Selection, kind: MediaKind): Exclude<VideoSourceImportPurpose, "qwen-vision"> | undefined {
  if (isHappyWanSelection(selection)) return "happywan";
  if (kind !== "video" || !videoSourceRolesForSelection(selection).length) return undefined;
  return selection.provider_id.startsWith("volcengine-") ? "seedance-video" : "wan-video";
}

export function videoSourceImportPolicy(purpose: VideoSourceImportPurpose, kind: MediaKind) {
  if (purpose === "happywan") return happyWanLocalMedia[kind];
  if (kind !== "video") return undefined;
  // Asset-based composition accepts up to 128 MiB per source.
  if (purpose === "qwen-vision") return { maxBytes: 128 * 1024 * 1024, mediaTypes: happyWanLocalMedia.video.mediaTypes };
  return {maxBytes: purpose === "wan-video" ? 100 * 1024 * 1024 : happyWanLocalMedia.video.maxBytes,
    mediaTypes: happyWanLocalMedia.video.mediaTypes};
}

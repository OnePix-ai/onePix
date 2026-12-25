import { happyWanLocalMedia, isHappyWanSelection } from "./happywan.js";
import { videoSourceRolesForSelection } from "./video-source-media.js";

type Selection = Parameters<typeof isHappyWanSelection>[0];
type MediaKind = "image" | "audio" | "video";
export type VideoSourceImportPurpose = "happywan" | "wan-video" | "seedance-video" | "qwen-vision" | "compose";

// These exact IDs share the native DashScope video URL contract. Keep media
// import consent and the provider's reference_video bindings on the same list.
// https://help.aliyun.com/zh/model-studio/vision
// https://help.aliyun.com/zh/model-studio/qwen-api-via-dashscope
export const dashScopeQwenVideoModelIds: readonly string[] = Object.freeze([
  "qwen3.8-max", "qwen3.5-plus-2026-02-15",
  "qwen4-max", "qwen4-35b-a3b", "qwen3.8-flash", "qwen3.8-max-0902", "qwen3.8-27b",
  "qwen3.7-max-2026-06-08", "qwen3.7-plus", "qwen3.7-plus-2026-05-26", "qwen3.7-flash", "qwen3.7-flash-2026-07-15",
  "qwen3.6-plus", "qwen3.6-plus-2026-04-02", "qwen3.6-flash", "qwen3.6-flash-2026-04-16",
  "qwen3.6-27b", "qwen3.6-35b-a3b",
  "qwen3.5-plus", "qwen3.5-plus-2026-04-20", "qwen3.5-flash", "qwen3.5-flash-2026-02-23",
  "qwen3.5-397b-a17b", "qwen3.5-122b-a10b", "qwen3.5-35b-a3b", "qwen3.5-27b",
  "qwen3-vl-plus", "qwen3-vl-flash",
]);

/** Reviewed asset-analysis routes that accept video URLs in their vision API. */
export function supportsQwenVisionVideo(selection?: Selection): boolean {
  if (!selection || selection.workflow_id) return false;
  return selection.provider_id === "dashscope"
    ? dashScopeQwenVideoModelIds.includes(selection.model_id)
    : selection.provider_id === "aliyun-token-plan" && [
      "qwen3.6-flash", "qwen3.6-plus", "qwen3.7-plus", "qwen3.8-max", "qwen3.8-flash", "qwen4-max", "qwen4-max-preview",
    ].includes(selection.model_id);
}

export function videoSourceImportPurpose(selection: Selection, kind: MediaKind): Exclude<VideoSourceImportPurpose, "qwen-vision" | "compose"> | undefined {
  if (isHappyWanSelection(selection)) return "happywan";
  if (kind !== "video" || !videoSourceRolesForSelection(selection).length) return undefined;
  return selection.provider_id.startsWith("volcengine-") ? "seedance-video" : "wan-video";
}

export function videoSourceImportPolicy(purpose: VideoSourceImportPurpose, kind: MediaKind) {
  if (purpose === "compose") {
    if (kind === "audio") return { maxBytes: 64 * 1024 * 1024, mediaTypes: ["audio/mpeg", "audio/wav", "audio/mp4"] };
    if (kind === "video") return { maxBytes: 128 * 1024 * 1024, mediaTypes: ["video/mp4", "video/quicktime"] };
    return undefined;
  }
  if (purpose === "happywan") return happyWanLocalMedia[kind];
  if (kind !== "video") return undefined;
  // Asset-based composition accepts up to 128 MiB per source.
  if (purpose === "qwen-vision") return { maxBytes: 128 * 1024 * 1024, mediaTypes: happyWanLocalMedia.video.mediaTypes };
  return {maxBytes: purpose === "wan-video" ? 100 * 1024 * 1024 : happyWanLocalMedia.video.maxBytes,
    mediaTypes: happyWanLocalMedia.video.mediaTypes};
}

/** Beijing Model Studio partner models. Keep exact case and namespaces in stored selections. */
type Role = "first_frame" | "middle_frame" | "last_frame" | "first_clip" | "reference_image" | "reference_video" | "reference_audio";
type Selection = { provider_id: string; model_id: string; workflow_id?: string | undefined };
const frames = ["first_frame", "last_frame"] as const;
const keyframes = ["first_frame", "middle_frame", "last_frame"] as const;
const references = ["reference_image", "reference_video", "reference_audio"] as const;
const omni = ["reference_image", "reference_video", "first_clip"] as const;
const wide = ["16:9", "9:16", "1:1"] as const;
const ratios = [...wide, "4:3", "3:4"] as const;
const hd = ["720P", "1080P"] as const;
const kling3 = { family: "kling3", min: 3, max: 15, resolutions: [...hd, "4K"], ratios: wide, audio: "optional", imageMB: 10 } as const;
const kling4 = { family: "kling4", min: 3, max: 30, resolutions: [...hd, "4K"], ratios: [...wide,"21:9"], audio: "fixed", imageMB: 30 } as const;
const pix = { family: "pixverse", seed: true, min: 3, max: 60, resolutions: ["480P", ...hd, "2K"], ratios: [...ratios,"3:2","2:3","21:9"], audio: "optional", imageMB: 20 } as const;
const vidu = { family: "vidu", seed: true, min: 3, max: 16, resolutions: ["540P", ...hd, "2K", "4K"], ratios, audio: "unspecified", imageMB: 50 } as const;
const noRefs = { images: 0, videos: 0, audioTracks: 0 } as const;
export interface BailianPartnerVideo {
  readonly family: "kling3" | "kling4" | "minimax" | "pixverse" | "vidu";
  readonly roles: readonly Role[];
  readonly seed?: true;
  readonly negativePrompt?: true;
  readonly min: number;
  readonly max: number;
  readonly resolutions: readonly string[];
  readonly ratios: readonly string[];
  readonly audio: "optional" | "fixed" | "unspecified";
  readonly imageMB: number;
  readonly images: number;
  readonly videos: number;
  readonly audioTracks: number;
}

const partners = new Map<string, BailianPartnerVideo>([
  ["kling/kling-v3-turbo-video-generation", { ...kling3, ...noRefs, roles: ["first_frame"], resolutions: hd, audio: "fixed" }],
  ["kling/kling-v3-video-generation", { ...kling3, ...noRefs, roles: frames, negativePrompt: true }],
  ["kling/kling-v3-omni-video-generation", { ...kling3, roles: [...frames, ...omni], negativePrompt: true, images: 7, videos: 1, audioTracks: 0 }],
  ["kling/kling-v4-video-generation", { ...kling4, ...noRefs, roles: keyframes }],
  ["kling/kling-v4-omni-reference-video-generation", { ...kling4, roles: [...keyframes, ...omni], images: 10, videos: 5, audioTracks: 0 }],
  ["MiniMax/MiniMax-H3", { family: "minimax", roles: [...frames, ...references], min: 4, max: 15,
    resolutions: ["768P", "2K"], ratios: [...ratios, "21:9", "adaptive"], audio: "fixed", imageMB: 30, images: 9, videos: 3, audioTracks: 3 }],
  ["pixverse/pixverse-v7-t2v", { ...pix, ...noRefs, roles: [] }],
  ["pixverse/pixverse-v7-it2v", { ...pix, ...noRefs, roles: ["first_frame"], ratios: [] }],
  ["pixverse/pixverse-v7-r2v", { ...pix, roles: references, ratios: [...pix.ratios, "auto"], imageMB: 10, images: 30, videos: 5, audioTracks: 10 }],
  ["vidu/viduq4-preview_img2video", { ...vidu, ...noRefs, roles: ["first_frame"], ratios: [] }],
  ["vidu/viduq4-preview_reference2video", { ...vidu, ...noRefs, roles: ["reference_image"], images: 15 }],
]);

for (const spec of partners.values()) {
  Object.freeze(spec.roles);
  Object.freeze(spec.resolutions);
  Object.freeze(spec.ratios);
  Object.freeze(spec);
}

export const bailianPartnerVideoIds = Object.freeze([...partners.keys()]);
export function bailianPartnerVideo(selection: Selection): BailianPartnerVideo | undefined {
  return !selection.workflow_id && selection.provider_id === "dashscope" ? partners.get(selection.model_id) : undefined;
}

/** Local uploads also respect onePix's 100 MiB video import limit. */
export function bailianPartnerInput(spec: BailianPartnerVideo, kind: "image" | "video" | "audio") {
  const kling = spec.family === "kling3" || spec.family === "kling4";
  if (kind === "video") return { maxBytes: (kling ? 100 : 50) * 1024 ** 2, mediaTypes: ["video/mp4", "video/quicktime"] };
  if (kind === "audio") return {
    maxBytes: 15 * 1024 ** 2,
    mediaTypes: ["audio/mpeg", "audio/wav", "audio/x-wav", ...(spec.family === "pixverse" ? ["audio/mp4"] : [])],
  };
  return {
    maxBytes: spec.imageMB * 1024 ** 2,
    mediaTypes: ["image/jpeg", "image/png", ...(!kling ? ["image/webp"] : []),
      ...(spec.family === "minimax" ? ["image/heic", "image/heif"] : [])],
  };
}

export function validPartnerPrompt(model: BailianPartnerVideo, prompt: string, mediaCount: number): boolean {
  if (!prompt.trim()) return mediaCount > 0 &&
    ((model.family === "kling4" && !model.videos) || (model.family === "vidu" && !model.images));
  const length = Array.from(prompt).length;
  if (model.family === "kling4") {
    const ascii = prompt.match(/[\x00-\x7f]/gu)?.length ?? 0;
    return ascii * 11 + (length - ascii) * 26 <= 286_000;
  }
  return length <= (model.family === "kling3" ? 2500 : model.family === "minimax" ? 7000 : 20_000);
}

export function validPartnerMedia(model: BailianPartnerVideo, roles: readonly string[], params: Readonly<Record<string,unknown>>): boolean {
  if (roles.some(role => !model.roles.some(kind => kind === role))) return false;
  const count = (kind: Role) => roles.filter(role => role === kind).length;
  const first = count("first_frame"), last = count("last_frame"), clip = count("first_clip");
  const frames = first + last + count("middle_frame");
  const images = count("reference_image"), videos = count("reference_video"), audio = count("reference_audio");
  if (first > 1 || last > 1 || clip > 1 || images > model.images || videos > model.videos || audio > model.audioTracks) return false;
  const { duration, resolution, ratio, watermark, seed, negative_prompt } = params;
  if (Object.keys(params).some(key => !["duration", "resolution", "ratio", "watermark", "audio", "seed", "negative_prompt"].includes(key))) return false;
  if (watermark !== undefined && typeof watermark !== "boolean") return false;
  if (seed !== undefined && (!model.seed || typeof seed !== "number" || !Number.isInteger(seed) || seed < 0 || seed > 2_147_483_647)) return false;
  if (negative_prompt !== undefined && (!model.negativePrompt || typeof negative_prompt !== "string" || [...negative_prompt].length > 2500)) return false;
  if (duration !== undefined && (typeof duration !== "number" || !Number.isInteger(duration) || duration < model.min || duration > model.max)) return false;
  if (resolution !== undefined && (typeof resolution !== "string" || !model.resolutions.includes(resolution))) return false;
  if (ratio !== undefined && (typeof ratio !== "string" || !model.ratios.includes(ratio))) return false;
  if (params.audio !== undefined && (model.audio !== "optional" || typeof params.audio !== "boolean")) return false;
  switch (model.family) {
    case "kling4": return frames + images <= 10 && videos + clip <= 5 && roles.length <= 15;
    case "kling3":
      if (last && !first || (videos || clip) && params.audio === true) return false;
      if (clip) return !frames && !videos && images <= 4;
      if (videos) return !last && !(first && images) && images <= 4 && Number(duration ?? 5) <= 10;
      return !(frames && images);
    case "minimax": return frames ? frames === roles.length : !!roles.length || ratio !== "adaptive";
    case "pixverse":
      if (!model.roles.length) return !roles.length;
      if (!model.images) return first === 1;
      return roles.length > 0 && (ratio !== "auto" || videos === 1);
    case "vidu": return model.images ? images > 0 : first === 1;
  }
}

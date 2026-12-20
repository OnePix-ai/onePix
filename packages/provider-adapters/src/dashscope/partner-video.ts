import { bailianPartnerInput, bailianPartnerVideo, bailianPartnerVideoIds, type BailianPartnerVideo } from "@onepix/domain";
import type { DirectVideoConfiguration, StrictJsonRecord, StrictJsonValue, VideoGenerationRequest } from "@onepix/model-ports";
import { createDirectMediaParameterValidator } from "../direct-media/parameters.js";

// These partner models share the Beijing async endpoint. Their wire fields differ
// even for the same onePix media role and resolution.
export function partnerForId(model_id: string) {
  return bailianPartnerVideo({ provider_id: "dashscope", model_id });
}

/** Exact HTTPS hosts in the Beijing video task response examples. Never
 * derive an allowed host from an upstream URL or add it to saved settings. */
export function partnerResultOrigins(modelId: string): readonly string[] {
  switch (partnerForId(modelId)?.family) {
    case "kling3":
    case "kling4": return ["https://v2-fdl.kechuangai.com", "https://v4-fdl.kechuangai.com"];
    case "pixverse": return ["https://media.pixverseai.cn"];
    case "vidu": return ["https://prod-ss-vidu.s3.cn-northwest-1.amazonaws.com.cn"];
    default: return [];
  }
}

const validators = new Map(bailianPartnerVideoIds.map(id => {
  const spec = partnerForId(id)!;
  return [id, createDirectMediaParameterValidator({
    duration: { default: 5, kind: "integer", minimum: spec.min, maximum: spec.max },
    resolution: { kind: "enum", values: spec.resolutions },
    ...(spec.ratios.length ? { ratio: { kind: "enum", values: spec.ratios } } : {}),
    ...(spec.audio === "optional" && { audio: { default: false, kind: "boolean" } }),
    ...(spec.seed && { seed: { kind: "integer", minimum: 0, maximum: 2_147_483_647 } }),
    ...(spec.negativePrompt && {
      negative_prompt: { kind: "string", minimum_length: 0, maximum_length: 2500 },
    }),
    watermark: { default: false, kind: "boolean" },
  })] as const;
}));

export const partnerVideoValidator = (id: string) => validators.get(id);

export function partnerMediaType(spec: BailianPartnerVideo, role: string): string {
  if (!spec.roles.some(value => value === role)) throw new TypeError("Unsupported partner input");
  switch (spec.family) {
    case "kling3":
    case "kling4":
      if (role === "first_clip") return "base";
      if (role === "reference_video") return "feature";
      return role === "reference_image" ? "refer" : role;
    case "minimax":
      if (role === "reference_audio") return "driving_audio";
      if (role === "reference_video") return "feature";
      return role === "reference_image" ? "image_url" : role;
    case "pixverse":
      return role === "reference_video" ? "video_url" : role === "reference_audio" ? "audio_url" : "image_url";
    case "vidu": return "image";
  }
}

// Vidu Q4 reference accepts only exact size strings for each tier.
const viduSizes: Record<string, readonly string[]> = {
  "540P": ["1024*576", "576*1024", "1024*1024", "1024*768", "768*1024"],
  "720P": ["1280*720", "720*1280", "1280*1280", "1280*960", "960*1280"],
  "1080P": ["1920*1080", "1080*1920", "1808*1808", "1920*1440", "1440*1920"],
  "2K": ["2560*1440", "1440*2560", "1440*1440", "1920*1440", "1440*1920"],
  "4K": ["3840*2160", "2160*3840", "2160*2160", "2880*2160", "2160*2880"],
};

export function partnerCanvasParameters(request: VideoGenerationRequest): StrictJsonRecord {
  const spec = partnerForId(request.selection.model_id)!;
  const {width, height, parameters} = request;
  const short = Math.min(width, height);
  const tier = short >= 2160 ? "4K" : short >= 1440 ? "2K" : short >= 1080 ? "1080P" : "720P";
  const resolution = spec.family === "minimax" ? (short >= 1440 ? "2K" : "768P")
    : spec.resolutions.includes(tier) ? tier : short > 720 ? "1080P" : "720P";
  const ratio = spec.ratios.find(value => {
    const [w,h] = value.split(":").map(Number);
    return w && h && Math.abs(width / height - w / h) < 0.02;
  });
  return { resolution, ...(spec.ratios.length && { ratio: ratio ?? (width < height ? "9:16" : "16:9") }), ...parameters };
}

export function partnerBody(model: string, prompt: string, inputs: readonly {kind:string;url:string}[], parameters: StrictJsonRecord): StrictJsonRecord {
  const spec = partnerForId(model)!;
  const { resolution, ratio, duration, negative_prompt, ...common } = parameters;
  const hasFrame = inputs.some(item => item.kind.endsWith("_frame"));
  const base = inputs.some(item => item.kind === "first_clip");
  const input = {
    ...(prompt.trim() && {prompt}),
    ...(negative_prompt !== undefined && {negative_prompt}),
    ...(inputs.length && {media:inputs.map(({kind,url}) => ({type:partnerMediaType(spec,kind),url}))}),
  };
  if (typeof resolution !== "string" || typeof duration !== "number") throw new TypeError();
  const output: Record<string, StrictJsonValue> = { ...common, duration, resolution };
  switch (spec.family) {
    case "kling3":
    case "kling4": {
      delete output.resolution;
      output.mode = resolution === "4K" ? "4k" : resolution === "720P" ? "std" : "pro";
      if (spec.family === "kling3" && base) delete output.duration;
      if (ratio && ((!hasFrame && !base) || spec.family === "kling4" && spec.videos)) output.aspect_ratio = ratio;
      break;
    }
    case "minimax":
      output.ratio = hasFrame ? "adaptive" : ratio ?? "adaptive";
      break;
    case "pixverse":
      if (ratio) output.aspect_ratio = ratio;
      break;
    case "vidu":
      if (spec.images) {
        const size = viduSizes[resolution]?.[spec.ratios.indexOf(String(ratio))];
        if (!size) throw new TypeError();
        output.size = size;
      }
  }
  return {model, input, parameters: output};
}

export function partnerMediaLimits(spec: BailianPartnerVideo, kind: "image" | "video" | "audio") {
  const { maxBytes, mediaTypes } = bailianPartnerInput(spec, kind);
  return { maxBytes, mimeTypes: new Set(mediaTypes) };
}

export function partnerDirectVideo(spec: BailianPartnerVideo): DirectVideoConfiguration {
  return {
    max_reference_images: spec.images, max_reference_videos: spec.videos, max_reference_audio: spec.audioTracks,
    frames_and_references: spec.family === "kling4" && spec.videos ? "combined" :
      spec.family === "kling3" && spec.videos ? "conditional" : "separate",
    last_frame_requires_first: spec.family === "kling3",
    audio_reference_requires_image: false, native_audio: spec.audio !== "unspecified", default_generate_audio: spec.audio === "fixed",
    min_duration_seconds: spec.min, max_duration_seconds: spec.max,
    output_sizes: ([ [1280,720], [1920,1080] ] as const).flatMap(([width,height]) =>
      [{width, height}, {width:height, height:width}]),
  };
}

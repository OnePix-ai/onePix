import type { DirectVideoConfiguration } from "@onepix/model-ports";
import { createDirectMediaParameterValidator } from "../direct-media/parameters.js";

const seedance2 = { modern: false, maxImages: 9, maxVideos: 3, maxAudio: 3, maxDuration: 15 };
const seedance25 = { modern: true, maxImages: 30, maxVideos: 10, maxAudio: 10, maxDuration: 30 };
const standardResolutions = ["480p", "720p"] as const;
const hdResolutions = [...standardResolutions, "1080p"] as const;
const seedance2Compact = { ...seedance2, resolutions: standardResolutions };
const definitions = {
  "doubao-seedance-2.5": { ...seedance25, resolutions: hdResolutions },
  "doubao-seedance-2.5-flash": {
    ...seedance25, maxImages: 10, maxVideos: 5, maxAudio: 5, resolutions: standardResolutions,
  },
  "doubao-seedance-2.0": { ...seedance2, resolutions: [...hdResolutions, "4k"] },
  "doubao-seedance-2.0-fast": seedance2Compact,
  "doubao-seedance-2.0-mini": seedance2Compact,
} as const;
const manualDefinition = { modern: true, maxImages: 0, maxVideos: 0, maxAudio: 0, maxDuration: 12, resolutions: ["720p"] } as const;

export const agentPlanVideoModelIds = Object.keys(definitions);

export function agentPlanVideoModelDefinition(modelId: string, manual = false) {
  if (manual) return manualDefinition;
  if (!Object.hasOwn(definitions, modelId)) throw new TypeError("Unknown Agent Plan video model");
  return definitions[modelId as keyof typeof definitions];
}

export function agentPlanVideoDurations(modelId: string, manual = false) {
  return Array.from({ length: agentPlanVideoModelDefinition(modelId, manual).maxDuration - 3 }, (_, index) => index + 4);
}

export function agentPlanVideoInputRoles(manual = false, videoReferences = true): readonly ("first_frame" | "last_frame" | "reference_image" | "reference_video" | "reference_audio")[] {
  if (manual) return ["first_frame"];
  return videoReferences
    ? ["first_frame", "last_frame", "reference_image", "reference_video", "reference_audio"]
    : ["first_frame", "last_frame", "reference_image", "reference_audio"];
}

/** Exact first-frame sizes within the native compositor's supported canvases. */
export const agentPlanVideoProductionOutputs = [
  { id: "video", resolution: "1080p", width: 1080, height: 1920 },
  { id: "video-1080p-landscape", resolution: "1080p", width: 1920, height: 1080 },
  { id: "video-720p-portrait", resolution: "720p", width: 720, height: 1280 },
  { id: "video-720p-landscape", resolution: "720p", width: 1280, height: 720 },
] as const;

const flashDirectCanvases = [
  ...agentPlanVideoProductionOutputs,
  { resolution: "480p", width: 854, height: 480 },
  { resolution: "480p", width: 480, height: 854 },
] as const;

/** The 2.5 Flash direct route also accepts native 480p landscape and portrait. */
export function agentPlanDirectVideoCanvases(modelId?: string) {
  return modelId === "doubao-seedance-2.5-flash" ? flashDirectCanvases : agentPlanVideoProductionOutputs;
}

export function agentPlanDirectVideoConfiguration(modelId: string, manual: boolean, videoReferences = true): DirectVideoConfiguration {
  const model = agentPlanVideoModelDefinition(modelId, manual);
  const resolutions = new Set<string>(model.resolutions);
  const durations = agentPlanVideoDurations(modelId, manual);
  return {
    ...(videoReferences && !manual && { max_reference_videos: model.maxVideos }),
    max_reference_images: model.maxImages,
    max_reference_audio: model.maxAudio,
    frames_and_references: "separate",
    last_frame_requires_first: true,
    audio_reference_requires_image: !model.modern,
    native_audio: !manual,
    default_generate_audio: agentPlanVideoParameterValidator(modelId, manual).parse({}).generate_audio === true,
    output_sizes: agentPlanDirectVideoCanvases(manual ? undefined : modelId)
      .filter(output => resolutions.has(output.resolution)).map(({width,height}) => ({width,height})),
    min_duration_seconds: durations[0]!,
    max_duration_seconds: model.maxDuration,
  };
}

const validators = new Map<string, ReturnType<typeof createDirectMediaParameterValidator>>();
const manualValidator = createDirectMediaParameterValidator({
  duration: { kind: "enum", values: agentPlanVideoDurations("", true), default: 5 },
  generate_audio: { kind: "enum", values: [false], default: false },
  ratio: { kind: "enum", values: ["adaptive"], default: "adaptive" },
  resolution: { kind: "enum", values: manualDefinition.resolutions, default: "720p" },
  return_last_frame: { kind: "enum", values: [false], default: false },
  watermark: { kind: "boolean", default: false },
});

export function agentPlanVideoParameterValidator(modelId: string, manual = false) {
  if (manual) return manualValidator;
  const existing = validators.get(modelId);
  if (existing !== undefined) return existing;
  const model = agentPlanVideoModelDefinition(modelId);
  const validator = createDirectMediaParameterValidator({
    duration: { kind: "enum", values: [-1, ...agentPlanVideoDurations(modelId)], default: 5 },
    generate_audio: { kind: "boolean", default: true },
    ratio: { kind: "enum", values: ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"], default: "adaptive" },
    resolution: { kind: "enum", values: model.resolutions, default: "720p" },
    return_last_frame: { kind: "boolean", default: false },
    watermark: { kind: "boolean", default: false },
    web_search: { kind: "boolean", default: false },
  });
  validators.set(modelId, validator);
  return validator;
}

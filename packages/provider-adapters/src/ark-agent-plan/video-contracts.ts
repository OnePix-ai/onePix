import { z } from "zod";
import { createDirectMediaParameterValidator } from "../direct-media/parameters.js";

const seedance2 = { modern: false, maxImages: 9, maxAudio: 3, maxDuration: 15 };
const seedance25 = { modern: true, maxImages: 30, maxAudio: 10, maxDuration: 30 };
const standardResolutions = ["480p", "720p"] as const;
const hdResolutions = [...standardResolutions, "1080p"] as const;
const seedance2Compact = { ...seedance2, resolutions: standardResolutions };
const definitions = {
  "doubao-seedance-2.5": { ...seedance25, resolutions: hdResolutions },
  "doubao-seedance-2.5-flash": {
    ...seedance25, maxImages: 10, maxAudio: 5, resolutions: standardResolutions,
    backendModelId: "doubao-seedance-2-5-flash-261115",
  },
  "doubao-seedance-2.0": { ...seedance2, resolutions: [...hdResolutions, "4k"] },
  "doubao-seedance-2.0-fast": seedance2Compact,
  "doubao-seedance-2.0-mini": seedance2Compact,
} as const;
const manualDefinition = { modern: true, maxImages: 0, maxAudio: 0, maxDuration: 12, resolutions: ["720p"] } as const;

export const agentPlanVideoModelIds = Object.keys(definitions);

export function agentPlanVideoModelDefinition(modelId: string, manual = false) {
  if (manual) return manualDefinition;
  if (!Object.hasOwn(definitions, modelId)) throw new TypeError("Unknown Agent Plan video model");
  return definitions[modelId as keyof typeof definitions];
}

export function agentPlanVideoDurations(modelId: string, manual = false) {
  return Array.from({ length: agentPlanVideoModelDefinition(modelId, manual).maxDuration - 3 }, (_, index) => index + 4);
}

export function isAgentPlanVideoResponseModel(modelId: string, responseId: string, manual = false): boolean {
  const model = agentPlanVideoModelDefinition(modelId, manual);
  return responseId === modelId || ("backendModelId" in model && responseId === model.backendModelId);
}

export function agentPlanVideoInputRoles(manual = false): readonly ("first_frame" | "last_frame" | "reference_image" | "reference_audio")[] {
  return manual ? ["first_frame"] : ["first_frame", "last_frame", "reference_image", "reference_audio"];
}

/** Exact first-frame sizes within the native compositor's supported canvases. */
export const agentPlanVideoProductionOutputs = [
  { id: "video", resolution: "1080p", width: 1080, height: 1920 },
  { id: "video-1080p-landscape", resolution: "1080p", width: 1920, height: 1080 },
  { id: "video-720p-portrait", resolution: "720p", width: 720, height: 1280 },
  { id: "video-720p-landscape", resolution: "720p", width: 1280, height: 720 },
] as const;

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

// Preserve officially extensible response fields while pinning the task and model in the adapter.
export const agentPlanVideoPollResponseSchema = z.object({
  id: z.string().min(1).max(256),
  model: z.string().min(1).max(256),
  status: z.string().min(1).max(256),
  content: z.object({ video_url: z.string().url() }).passthrough().optional(),
}).passthrough();

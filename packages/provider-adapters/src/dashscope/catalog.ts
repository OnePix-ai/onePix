import { bailianPartnerVideoIds } from "@onepix/domain";
import { partnerForId } from "./partner-video.js";
import { happyWanInputRoles } from "./happywan.js";
import { dashScopeSpeechModels } from "./speech.js";
import type { ModelDescriptor, VideoGenerationRequest } from "@onepix/model-ports";
import {
  dashScopeImageModelVersion,
  dashScopeImageParameterValidator,
  dashScopeQwenImageIds,
  dashScopeVideoParameterValidator,
  dashScopeVisionModelVersion,
  dashScopeVisionModels,
  dashScopeVisionParameterValidator,
} from "./schemas.js";

const ADAPTER = Object.freeze({ id: "dashscope-media", version: "1.0.0" });
const MANAGED_MODEL_VERSION = "provider-managed";

type DashScopeVideoProtocol =
  | "dashscope-video-partner"
  | "dashscope-video-wan3"
  | "dashscope-video-happywan"
  | "dashscope-video-edit"
  | "dashscope-video-legacy-first-frame"
  | "dashscope-video-reference"
  | "dashscope-video-text"
  | "dashscope-video-wan-media";

export function dashScopeVideoProtocol(modelId: string): {
  readonly inputRoles: readonly VideoGenerationRequest["inputs"][number]["kind"][];
  readonly protocol: DashScopeVideoProtocol;
  readonly version: string;
} | undefined {
  switch (modelId) {
    case "wan3.0-video":
    case "wan3.0-video-prime": return {
      inputRoles: happyWanInputRoles, protocol: "dashscope-video-wan3", version: MANAGED_MODEL_VERSION,
    };
    case "happywan":
    case "happywan-prime":
    case "happywan-prime-us": return {
      inputRoles: happyWanInputRoles, protocol: "dashscope-video-happywan", version: MANAGED_MODEL_VERSION,
    };
    case "wan2.6-i2v": return {
      inputRoles: ["first_frame"],
      protocol: "dashscope-video-legacy-first-frame",
      version: "2026-01-01",
    };
    case "wan2.7-i2v":
    case "wan2.7-i2v-2026-04-25": return {
      inputRoles: ["first_frame", "last_frame", "first_clip", "driving_audio"],
      protocol: "dashscope-video-wan-media",
      version: modelId === "wan2.7-i2v" ? MANAGED_MODEL_VERSION : "2026-04-25",
    };
    case "wan2.7-r2v":
    case "wan2.7-r2v-2026-06-12": return {
      inputRoles: ["first_frame", "reference_image", "reference_video", "reference_audio"],
      protocol: "dashscope-video-reference",
      version: modelId === "wan2.7-r2v" ? MANAGED_MODEL_VERSION : "2026-06-12",
    };
    case "wan2.7-t2v":
    case "wan2.7-t2v-2026-06-12": return {
      inputRoles: ["reference_audio"],
      protocol: "dashscope-video-text",
      version: modelId === "wan2.7-t2v" ? MANAGED_MODEL_VERSION : "2026-06-12",
    };
    case "wan2.7-videoedit": return {
      inputRoles: ["first_clip", "reference_image"],
      protocol: "dashscope-video-edit",
      version: "2026-01-01",
    };
    default: {
      const spec = partnerForId(modelId);
      return spec && { inputRoles: spec.roles, protocol: "dashscope-video-partner", version: MANAGED_MODEL_VERSION };
    }
  }
}

function model(
  modelId: string,
  version: string,
  capability: "image" | "video" | "vision" | "transcription",
  inputModalities: ModelDescriptor["input_modalities"],
  outputModalities: ModelDescriptor["output_modalities"],
  parameterSchema: ModelDescriptor["parameter_schema"],
): ModelDescriptor {
  return Object.freeze({
    adapter: ADAPTER,
    capabilities: Object.freeze([capability]),
    input_modalities: Object.freeze([...inputModalities]),
    model_id: modelId,
    output_modalities: Object.freeze([...outputModalities]),
    parameter_schema: parameterSchema,
    provider_id: "dashscope",
    verified: true,
    version,
  });
}

function vision({ id: modelId, video }: typeof dashScopeVisionModels[number]): ModelDescriptor {
  return model(modelId, dashScopeVisionModelVersion(modelId)!, "vision",
    video ? ["text", "image", "video"] : ["text", "image"],
    ["text", "json"], dashScopeVisionParameterValidator(modelId)!.parameter_schema);
}

function image(modelId: string, inputModalities: ModelDescriptor["input_modalities"]): ModelDescriptor {
  return model(modelId, dashScopeImageModelVersion(modelId), "image",
    inputModalities, ["image"], dashScopeImageParameterValidator(modelId)!.parameter_schema);
}

function video(
  modelId: string,
  inputModalities: ModelDescriptor["input_modalities"] = ["text", "image", "video", "audio"],
): ModelDescriptor {
  return model(modelId, dashScopeVideoProtocol(modelId)!.version, "video",
    inputModalities, ["video"], dashScopeVideoParameterValidator(modelId)!.parameter_schema);
}

export const dashScopeAsrModels = Object.freeze([
  "qwen-audio-3.1-asr-flash", "qwen-audio-3.0-asr-flash", "fun-asr-flash-2026-06-15", "qwen3-asr-flash",
].map(id => model(
  id, id === "fun-asr-flash-2026-06-15" ? "2026-06-15" : MANAGED_MODEL_VERSION,
  "transcription", ["audio"], ["text"],
  Object.freeze({ additionalProperties: false, properties: Object.freeze({}), type: "object" }),
)));

const models = Object.freeze([
  ...dashScopeVisionModels.map(vision),
  image("wan2.6-t2i", ["text"]),
  image("wan2.7-image", ["text", "image"]),
  image("wan2.7-image-pro", ["text", "image"]),
  ...dashScopeQwenImageIds.map(id => image(id, ["text", "image"])),
  video("wan2.6-i2v"),
  video("wan2.7-i2v"),
  video("wan2.7-i2v-2026-04-25"),
  video("wan2.7-r2v"),
  video("wan2.7-r2v-2026-06-12"),
  video("wan2.7-t2v", ["text", "audio"]),
  video("wan2.7-t2v-2026-06-12", ["text", "audio"]),
  video("wan2.7-videoedit"),
  video("wan3.0-video"),
  video("wan3.0-video-prime"),
  video("happywan"),
  video("happywan-prime"),
  video("happywan-prime-us"),
  ...bailianPartnerVideoIds.map(id => {
    const spec = partnerForId(id)!;
    const modalities: Array<"text" | "image" | "video" | "audio"> = ["text"];
    if (spec.roles.length) modalities.push("image");
    if (spec.videos) modalities.push("video");
    if (spec.audioTracks) modalities.push("audio");
    return video(id, modalities);
  }),
  ...dashScopeSpeechModels,
  ...dashScopeAsrModels,
]);

export function listDashScopeModelDescriptors(): readonly ModelDescriptor[] {
  return models;
}

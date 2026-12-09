import {
  createDirectMediaParameterValidator,
  type DirectMediaInputRole,
  type DirectMediaParameterValidator,
} from "../direct-media/index.js";
import type { ModelDescriptor } from "@onepix/model-ports";
import {tokenPlanSpeechVoiceIds} from "./speech-voices.js";
import { happyWanInputRoles, happyWanVideoParameters, isHappyWanModelId } from "../dashscope/happywan.js";

type TokenPlanMediaModel = string | Pick<
  ModelDescriptor,
  "capabilities" | "input_modalities" | "model_id"
>;

const qwenImageParameters = createDirectMediaParameterValidator({
  prompt_extend: { default: true, kind: "boolean" },
  watermark: { default: false, kind: "boolean" },
});
const wanImageParameters = createDirectMediaParameterValidator({
  thinking_mode: { default: true, kind: "boolean" },
  watermark: { default: false, kind: "boolean" },
});
const genericImageParameters = createDirectMediaParameterValidator({
  watermark: { default: false, kind: "boolean" },
});
const videoParameters = createDirectMediaParameterValidator({
  duration: { default: 5, kind: "integer", maximum: 10, minimum: 5 },
  prompt_extend: { default: true, kind: "boolean" },
  ratio: {
    default: "16:9",
    kind: "enum",
    values: ["16:9", "9:16", "1:1", "4:3", "3:4"],
  },
  resolution: {
    default: "1080P",
    kind: "enum",
    values: ["720P", "1080P"],
  },
  watermark: { default: false, kind: "boolean" },
});
// First-frame models derive their aspect from the image; text-video ratio and
// prompt-extension defaults are not part of this input protocol.
const firstFrameVideoParameters = createDirectMediaParameterValidator({
  duration: { default: 5, kind: "integer", maximum: 10, minimum: 5 },
  resolution: { default: "1080P", kind: "enum", values: ["720P", "1080P"] },
  watermark: { default: false, kind: "boolean" },
});
// Wan3 reference audio is a separate media item, not HappyHorse reference_voice.
// The audio input's semantic effect still needs task-specific live validation.
const wan3VideoParameters = createDirectMediaParameterValidator({
  audio: { kind: "boolean" },
  duration: { default: 5, kind: "integer", maximum: 30, minimum: 2 },
  prompt_extend: { default: true, kind: "boolean" },
  ratio: { default: "adaptive", kind: "enum", values: ["adaptive", "21:9", "16:9", "9:16", "1:1", "4:3", "3:4"] },
  resolution: { default: "1080P", kind: "enum", values: ["480P", "720P", "1080P"] },
  watermark: { default: false, kind: "boolean" },
});

const ttsParameters = createDirectMediaParameterValidator({
  format: { default: "mp3", kind: "enum", values: ["mp3"] },
  sample_rate: { default: 24_000, kind: "enum", values: [24_000] },
  voice: {
    default: "longanhuan_v3.6",
    kind: "enum",
    values: ["longanhuan_v3.6"],
  },
});

export interface TokenPlanVideoParameterAuthority {
  readonly protocol: "dashscope-video-happywan" | "token-plan-video-wan3" | "token-plan-video-reference" | "token-plan-video-first-frame" | "token-plan-video-text";
  readonly input_roles: readonly DirectMediaInputRole[];
  readonly parameters: DirectMediaParameterValidator;
}

export type TokenPlanImageProtocolFamily = "generic" | "qwen" | "wan";

export function tokenPlanImageProtocolFamily(
  modelValue: TokenPlanMediaModel,
): TokenPlanImageProtocolFamily {
  const modelId = modelIdFor(modelValue, "image");
  if (typeof modelValue === "string") {
    return modelId.startsWith("qwen-image") ? "qwen" : "wan";
  }
  if (modelId === "qwen-image-3.0-pro") return "qwen";
  if (modelId === "wan2.7-image" || modelId === "wan2.7-image-pro") return "wan";
  return "generic";
}

export function tokenPlanImageParameterValidator(
  modelValue: TokenPlanMediaModel,
): DirectMediaParameterValidator {
  switch (tokenPlanImageProtocolFamily(modelValue)) {
    case "qwen":
      return qwenImageParameters;
    case "wan":
      return wanImageParameters;
    case "generic":
      return genericImageParameters;
  }
}

export function tokenPlanVideoParameterValidator(
  modelValue: TokenPlanMediaModel,
): TokenPlanVideoParameterAuthority {
  const modelId = modelIdFor(modelValue, "video");
  if (isHappyWanModelId(modelId)) {
    if (modelId !== "happywan") throw unknownModel();
    return Object.freeze({ protocol: "dashscope-video-happywan", input_roles: happyWanInputRoles, parameters: happyWanVideoParameters });
  }
  if (modelId === "happyhorse-1.1-r2v") return Object.freeze({ protocol: "token-plan-video-reference", input_roles: Object.freeze(["reference_image"] as const), parameters: videoParameters });
  const modalities = typeof modelValue === "string"
    ? modelId === "wan3.0-video"
      ? ["image", "audio"]
      : modelId.includes("-r2v")
      ? ["image", "video"]
      : modelId.includes("-i2v")
      ? ["image"]
      : []
    : modelValue.input_modalities;
  if (modelId === "wan3.0-video" && modalities.includes("audio")) {
    return Object.freeze({protocol:"token-plan-video-wan3",input_roles:Object.freeze(["first_frame","last_frame","reference_image","reference_video","reference_audio"] as const),parameters:wan3VideoParameters});
  }
  const inputRoles = modalities.includes("video")
    ? [
        ...(modalities.includes("image")
          ? ["reference_image" as const]
          : []),
        "reference_video" as const,
      ]
    : modalities.includes("image")
    ? ["first_frame"] as const
    : [] as const;
  return Object.freeze({
    protocol: inputRoles.some(role=>role==="reference_video") ? "token-plan-video-reference" : inputRoles.some(role=>role==="first_frame") ? "token-plan-video-first-frame" : "token-plan-video-text",
    input_roles: Object.freeze(inputRoles),
    parameters: inputRoles.some(role => role === "first_frame") ? firstFrameVideoParameters : videoParameters,
  });
}

export function tokenPlanTtsParameterValidator(
  modelValue: TokenPlanMediaModel,
): DirectMediaParameterValidator {
  const voices=tokenPlanSpeechVoiceIds(modelIdFor(modelValue, "speech"));
  return voices.length===1?ttsParameters:createDirectMediaParameterValidator({
    format:{default:"mp3",kind:"enum",values:["mp3"]},
    sample_rate:{default:24_000,kind:"enum",values:[24_000]},
    voice:{default:"longanhuan_v3.6",kind:"enum",values:voices},
  });
}

function modelIdFor(
  value: TokenPlanMediaModel,
  capability: "image" | "speech" | "video",
): string {
  if (typeof value === "string") {
    if (value.length === 0 || value.length > 128) throw unknownModel();
    if (
      capability === "image" &&
      !value.startsWith("qwen-image") &&
      !value.startsWith("wan") ||
      capability === "video" &&
      value !== "happywan" &&
      value !== "wan3.0-video" &&
      !value.includes("t2v") &&
      !value.includes("i2v") &&
      !value.includes("r2v") ||
      capability === "speech" &&
      !value.toLowerCase().includes("tts")
    ) throw unknownModel();
    return value;
  }
  if (!value.capabilities.includes(capability)) throw unknownModel();
  return value.model_id;
}

function unknownModel(): TypeError {
  return new TypeError("Unknown Token Plan media model");
}

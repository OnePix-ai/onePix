import {
  createDirectMediaParameterValidator,
  type DirectMediaInputRole,
  type DirectMediaParameterValidator,
} from "../direct-media/index.js";

const qwenImageParameters = createDirectMediaParameterValidator({
  prompt_extend: { default: true, kind: "boolean" },
  watermark: { default: false, kind: "boolean" },
});
const wanImageParameters = createDirectMediaParameterValidator({
  thinking_mode: { default: true, kind: "boolean" },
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
  readonly input_roles: readonly DirectMediaInputRole[];
  readonly parameters: DirectMediaParameterValidator;
}

export function tokenPlanImageParameterValidator(
  modelId: string,
): DirectMediaParameterValidator {
  switch (modelId) {
    case "qwen-image-3.0-pro":
      return qwenImageParameters;
    case "wan2.7-image":
    case "wan2.7-image-pro":
      return wanImageParameters;
    default:
      throw unknownModel();
  }
}

export function tokenPlanVideoParameterValidator(
  modelId: string,
): TokenPlanVideoParameterAuthority {
  switch (modelId) {
    case "happyhorse-1.1-t2v":
      return Object.freeze({ input_roles: Object.freeze([]), parameters: videoParameters });
    case "happyhorse-1.1-i2v":
      return Object.freeze({
        input_roles: Object.freeze(["first_frame"] as const),
        parameters: videoParameters,
      });
    case "happyhorse-1.1-r2v":
      return Object.freeze({
        input_roles: Object.freeze([
          "reference_image",
          "reference_video",
        ] as const),
        parameters: videoParameters,
      });
    default:
      throw unknownModel();
  }
}

export function tokenPlanTtsParameterValidator(
  modelId: string,
): DirectMediaParameterValidator {
  if (modelId !== "qwen-audio-3.0-tts-plus") throw unknownModel();
  return ttsParameters;
}

function unknownModel(): TypeError {
  return new TypeError("Unknown Token Plan media model");
}

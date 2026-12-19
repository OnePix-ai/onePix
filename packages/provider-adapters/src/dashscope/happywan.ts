import {
  happyWanDefaults,
  happyWanDurations,
  happyWanFormats,
  happyWanRatios,
  happyWanResolutions,
  happyWanTaskTypes,
  isValidVideoSourceCombination,
} from "@onepix/domain";
import type { StrictJsonRecord, VideoGenerationRequest } from "@onepix/model-ports";
import { createDirectMediaParameterValidator, type DirectMediaParameterValidator } from "../direct-media/parameters.js";

export function isHappyWanModelId(modelId: string): boolean {
  return modelId === "happywan" || modelId === "happywan-prime" || modelId === "happywan-prime-us";
}

export const happyWanInputRoles = Object.freeze([
  "first_frame", "last_frame", "reference_image", "reference_video", "reference_audio",
] as const);

const happyWanParameters = {
  audio: { default: happyWanDefaults.audio, kind: "boolean" },
  duration: { default: happyWanDefaults.duration, kind: "enum", values: happyWanDurations },
  output_format: { default: happyWanDefaults.output_format, kind: "enum", values: happyWanFormats },
  ratio: { default: happyWanDefaults.ratio, kind: "enum", values: happyWanRatios },
  reference_task_type: { default: happyWanDefaults.reference_task_type, kind: "enum", values: happyWanTaskTypes },
  resolution: { default: happyWanDefaults.resolution, kind: "enum", values: happyWanResolutions },
  return_last_frame: { default: happyWanDefaults.return_last_frame, kind: "boolean" },
  watermark: { default: happyWanDefaults.watermark, kind: "boolean" },
} as const;
export const happyWanVideoParameters = createDirectMediaParameterValidator(happyWanParameters);
export const happyWanPrimeVideoParameters = createDirectMediaParameterValidator({
  ...happyWanParameters,
  resolution: { ...happyWanParameters.resolution, values: [...happyWanResolutions, "4K"] },
  ratio: { ...happyWanParameters.ratio, values: [...happyWanRatios, "UHD", "DCI"] },
  dynamic_range: { default: "sdr", kind: "enum", values: ["sdr", "hdr"] },
});

// Model Studio defines the pixel budget for each tier and ratio independently.
const canvasTiers = {
  "480P": [[854, 480], [752, 560], [640, 640], [560, 752], [480, 854], [992, 432]],
  "720P": [[1280, 720], [1112, 834], [960, 960], [834, 1112], [720, 1280], [1470, 630]],
  "1080P": [[1920, 1080], [1664, 1248], [1440, 1440], [1248, 1664], [1080, 1920], [2206, 946]],
} as const;
const canvasRatios = ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9"] as const;
export const happyWanVideoCanvases = Object.freeze(Object.entries(canvasTiers).flatMap(([resolution, sizes]) =>
  sizes.map(([width, height], index) => Object.freeze({ width, height, ratio: canvasRatios[index]!, resolution })),
));

export const happyWanPrimeCanvases = Object.freeze([
  ...happyWanVideoCanvases,
  ...([
    [3840, 2160, "UHD"], [4096, 2160, "DCI"], [3336, 2502, "4:3"], [2880, 2880, "1:1"],
    [2502, 3336, "3:4"], [2160, 3840, "9:16"], [4410, 1890, "21:9"],
  ] as const).map(([width, height, ratio]) => Object.freeze({ width, height, ratio, resolution: "4K" })),
]);

export function happyWanRequestParameters(
  request: VideoGenerationRequest, recovering: boolean, validator: DirectMediaParameterValidator,
): StrictJsonRecord {
  const authored = request.parameters;
  const inputs = request.source_media ?? request.inputs;
  const canvases = validator === happyWanPrimeVideoParameters ? happyWanPrimeCanvases : happyWanVideoCanvases;
  const canvas = canvases.find(size => size.width === request.width && size.height === request.height);
  const parameters = validator.parse({
    ...(canvas && { resolution: canvas.resolution }),
    ...(canvas && inputs.length === 0 && { ratio: canvas.ratio }),
    ...authored,
  });
  const minimum = request.minimum_duration_seconds;
  if (recovering || minimum === undefined || parameters.reference_task_type === "edit") return parameters;
  if (typeof parameters.duration === "number" && parameters.duration >= minimum) return parameters;
  if (authored.duration !== undefined) throw new TypeError("HappyWan duration cannot guarantee the requested source interval");
  return validator.parse({ ...parameters, duration: Math.max(2, Math.ceil(minimum)) });
}

export function assertHappyWanRequest(request: VideoGenerationRequest, parameters: StrictJsonRecord): void {
  const media = request.source_media ?? request.inputs;
  if (Array.from(request.prompt).length > 25_000 || (!request.prompt.trim() && media.length === 0)) {
    throw new TypeError("HappyWan requires a prompt or media");
  }
  if (!isValidVideoSourceCombination(request.selection, media.map(input => input.kind), parameters)) {
    throw new TypeError("Invalid HappyWan media combination");
  }
}

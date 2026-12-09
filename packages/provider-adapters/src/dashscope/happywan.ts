import {
  happyWanDefaults,
  happyWanDurations,
  happyWanFormats,
  happyWanRatios,
  happyWanResolutions,
  happyWanTaskTypes,
  isValidHappyWanMedia,
} from "@onepix/domain";
import type { StrictJsonRecord, VideoGenerationRequest } from "@onepix/model-ports";
import { createDirectMediaParameterValidator } from "../direct-media/parameters.js";

export function isHappyWanModelId(modelId: string): boolean {
  return modelId === "happywan" || modelId === "happywan-prime" || modelId === "happywan-prime-us";
}

export const happyWanInputRoles = Object.freeze([
  "first_frame", "last_frame", "reference_image", "reference_video", "reference_audio",
] as const);

export const happyWanVideoParameters = createDirectMediaParameterValidator({
  audio: { default: happyWanDefaults.audio, kind: "boolean" },
  duration: { default: happyWanDefaults.duration, kind: "enum", values: happyWanDurations },
  output_format: { default: happyWanDefaults.output_format, kind: "enum", values: happyWanFormats },
  ratio: { default: happyWanDefaults.ratio, kind: "enum", values: happyWanRatios },
  reference_task_type: { default: happyWanDefaults.reference_task_type, kind: "enum", values: happyWanTaskTypes },
  resolution: { default: happyWanDefaults.resolution, kind: "enum", values: happyWanResolutions },
  return_last_frame: { default: happyWanDefaults.return_last_frame, kind: "boolean" },
  watermark: { default: happyWanDefaults.watermark, kind: "boolean" },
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

export function happyWanRequestParameters(request: VideoGenerationRequest, recovering: boolean): StrictJsonRecord {
  const authored = request.parameters;
  const inputs = request.source_media ?? request.inputs;
  const canvas = happyWanVideoCanvases.find(size => size.width === request.width && size.height === request.height);
  const parameters = happyWanVideoParameters.parse({
    ...(canvas && { resolution: canvas.resolution }),
    ...(canvas && inputs.length === 0 && { ratio: canvas.ratio }),
    ...authored,
  });
  const minimum = request.minimum_duration_seconds;
  if (recovering || minimum === undefined || parameters.reference_task_type === "edit") return parameters;
  if (typeof parameters.duration === "number" && parameters.duration >= minimum) return parameters;
  if (authored.duration !== undefined) throw new TypeError("HappyWan duration cannot guarantee the requested source interval");
  return happyWanVideoParameters.parse({ ...parameters, duration: Math.max(2, Math.ceil(minimum)) });
}

export function assertHappyWanRequest(request: VideoGenerationRequest, parameters: StrictJsonRecord): void {
  const media = request.source_media ?? request.inputs;
  if (Array.from(request.prompt).length > 25_000 || (!request.prompt.trim() && media.length === 0)) {
    throw new TypeError("HappyWan requires a prompt or media");
  }
  const { reference_task_type: mode, ratio, duration } = parameters;
  if (typeof mode !== "string" || typeof ratio !== "string" || typeof duration !== "number" ||
      !isValidHappyWanMedia(media.map(input => input.kind), mode, ratio, duration)) {
    throw new TypeError("Invalid HappyWan media combination");
  }
}

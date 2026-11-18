import type { ModelDescriptor } from "@onepix/model-ports";
import { klingVideoParameterValidator } from "./schemas.js";

export const KLING_ADAPTER = Object.freeze({ id: "kling-video", version: "1.0.0" } as const);
export const KLING_MODEL_VERSION = "2026-01-01";

export const klingModels: readonly ModelDescriptor[] = Object.freeze([
  "kling-v2-5-turbo",
  "kling-v2-6",
  "kling-v3",
].map((modelId) => Object.freeze({
  adapter: KLING_ADAPTER,
  capabilities: Object.freeze(["video"] as const),
  input_modalities: Object.freeze(["text", "image"] as const),
  model_id: modelId,
  output_modalities: Object.freeze(["video"] as const),
  parameter_schema: klingVideoParameterValidator.parameter_schema,
  provider_id: "kling",
  verified: true,
  version: KLING_MODEL_VERSION,
})));

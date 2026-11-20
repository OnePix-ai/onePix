import { z } from "zod";

import { directMediaProtocolBindingBodySchema } from "../direct-media/contracts.js";
import { createDirectMediaParameterValidator } from "../direct-media/parameters.js";

// Agent Plan image contract v1, verified against the official image API on 2026-10-27.
export const agentPlanImageParameterValidator = createDirectMediaParameterValidator({
  output_format: { default: "png", kind: "enum", values: ["png", "jpeg"] },
  watermark: { default: false, kind: "boolean" },
});

export const agentPlanImageModelIds = Object.freeze([
  "doubao-seedream-5-0-pro", "doubao-seedream-5.0-flash", "doubao-seedream-5.0-pro", "doubao-seedream-5.5",
] as const);
export const agentPlanImageInputLimit = 10;
export const agentPlanManualImageInputLimit = 1;
export const agentPlanImageDimensions = Object.freeze({
  kind: "range" as const, multiple: 1, min_edge: 1, max_edge: 16_384,
  min_pixels: 921_600, max_pixels: 4_624_220, max_aspect_ratio: 16,
});

const imageRequest = z.object({
  image: z.array(z.string().max(64 * 1024 * 1024).regex(/^data:image\/(?:gif|jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/u)).max(agentPlanImageInputLimit).optional(),
  output_format: z.enum(["png", "jpeg"]),
  prompt: z.string().min(1).max(20_000),
  response_format: z.literal("b64_json"),
  size: z.string().regex(/^[1-9][0-9]{0,4}x[1-9][0-9]{0,4}$/u),
  watermark: z.boolean(),
}).strict();

export const agentPlanImageRequestSchema = imageRequest.extend({ model: z.enum(agentPlanImageModelIds) });
export const agentPlanManualImageRequestSchema = imageRequest.extend({
  image: imageRequest.shape.image.unwrap().max(agentPlanManualImageInputLimit).optional(),
  model: directMediaProtocolBindingBodySchema.shape.model_id,
});

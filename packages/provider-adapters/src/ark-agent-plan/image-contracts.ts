import { z } from "zod";

import { createDirectMediaParameterValidator } from "../direct-media/parameters.js";
import { seedreamImageResponseSchema } from "../volcengine-ark/schemas.js";

// Agent Plan image contract v1, verified against the official image API on 2026-10-27.
export const agentPlanImageParameterValidator = createDirectMediaParameterValidator({
  output_format: { default: "png", kind: "enum", values: ["png", "jpeg"] },
  watermark: { default: false, kind: "boolean" },
});

export const agentPlanImageModelIds = ["doubao-seedream-5-0-pro", "doubao-seedream-5.0-flash"] as const;
export const agentPlanImageInputLimit = 10;
export const agentPlanImageDimensions = Object.freeze({
  kind: "range" as const, multiple: 1, min_edge: 1, max_edge: 16_384,
  min_pixels: 921_600, max_pixels: 4_624_220, max_aspect_ratio: 16,
});

export const agentPlanImageRequestSchema = z.object({
  image: z.array(z.string().max(64 * 1024 * 1024).regex(/^data:image\/(?:gif|jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/u)).max(agentPlanImageInputLimit).optional(),
  model: z.enum(agentPlanImageModelIds),
  output_format: z.enum(["png", "jpeg"]),
  prompt: z.string().min(1).max(20_000),
  response_format: z.literal("b64_json"),
  size: z.string().regex(/^[1-9][0-9]{0,4}x[1-9][0-9]{0,4}$/u),
  watermark: z.boolean(),
}).strict();

export function parseAgentPlanImageResponse(value: unknown, modelId: string): string {
  const response = seedreamImageResponseSchema.extend({
    data: z.array(seedreamImageResponseSchema.shape.data.element.extend({
      output_format: z.enum(["png", "jpeg"]).optional(),
    }).passthrough()).length(1),
    model: z.string(),
    usage: seedreamImageResponseSchema.shape.usage.unwrap().extend({
      input_images: z.number().int().safe().nonnegative().optional(),
    }).passthrough().optional(),
  }).passthrough().parse(value);
  const backend = modelId === "doubao-seedream-5-0-pro"
    ? "doubao-seedream-5-0-pro-260628" : "doubao-seedream-5-0-flash-260915";
  if (response.model !== modelId && response.model !== backend) throw new TypeError("Image response model mismatch");
  return response.data[0]!.b64_json;
}

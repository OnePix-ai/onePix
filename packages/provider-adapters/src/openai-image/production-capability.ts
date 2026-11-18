import {
  productionCapabilitySchema,
  type ProductionCapabilityV1,
} from "@onepix/model-ports";

import {
  isReviewedOpenAiImageModel,
  OPENAI_IMAGE_MODEL_DESCRIPTOR_VERSION,
} from "./configuration.js";

/** The adapter supports ordered multipart edits with up to 16 reference images. */
export const openAiImageProductionCapability = productionCapabilitySchema.parse({
  schema_version: 1,
  mapping_version: "production-routes-1",
  adapter: { id: "openai-image", version: "1.0.0" },
  model_id: "gpt-image-2",
  model_version: OPENAI_IMAGE_MODEL_DESCRIPTOR_VERSION,
  capability: "image",
  routes: [{
    id: "reference-image",
    subjects: ["human", "animal", "object", "scene", "other"],
    inputs: [{
      role: "reference_image",
      min: 0,
      max: 16,
      media_types: ["image/png", "image/jpeg", "image/webp"],
      max_bytes: 16 * 1024 * 1024,
      streaming: false,
    }],
    max_total_bytes: 64 * 1024 * 1024,
    reference_derivation: true,
    lip_sync: "none",
    duration_seconds: [],
  }],
});

export function openAiImageProductionCapabilityFor(modelId: string): ProductionCapabilityV1 | undefined {
  if (!isReviewedOpenAiImageModel(modelId)) return undefined;
  return productionCapabilitySchema.parse({
    ...openAiImageProductionCapability,
    model_id: modelId,
  });
}

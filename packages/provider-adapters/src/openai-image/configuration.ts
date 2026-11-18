import {
  imageGenerationConstraintsSchema,
  type ImageGenerationConstraints,
} from "@onepix/model-ports";

export const OPENAI_IMAGE_MODEL_DESCRIPTOR_VERSION = "2026-04-21";

const standardConfiguration = parseConfiguration({
  schema_version: 1,
  id: "openai-image.standard-sizes",
  version: "1",
  dimensions: {
    kind: "sizes",
    sizes: [
      { width: 1024, height: 1024 },
      { width: 1536, height: 1024 },
      { width: 1024, height: 1536 },
    ],
  },
});

const rangeModelIds = [
  "gpt-image-2",
  "gpt-image-2-2026-04-21",
  "gpt-image-2.5-sunburst",
  "gpt-image-2.5-sunburst-2026-09-08",
  "gpt-image-2.5-flare",
  "gpt-image-2.5-flare-2026-09-08",
  "gpt-image-2.6-sunburst",
  "gpt-image-2.6-flare",
];

const reviewedConfigurations = new Map<string, ImageGenerationConstraints>();
for (const modelId of ["chatgpt-image-latest", "gpt-image-1.5", "gpt-image-1-mini"]) {
  reviewedConfigurations.set(modelId, standardConfiguration);
}
for (const modelId of rangeModelIds) {
  reviewedConfigurations.set(modelId, parseConfiguration({
    schema_version: 1,
    // Keep the catalog identifier safe for Agent history when the model version contains a dot.
    id: `openai-image.${modelId.replaceAll(".", "-")}`,
    version: "1",
    dimensions: {
      kind: "range",
      multiple: 16,
      min_edge: 16,
      max_edge: 3840,
      min_pixels: 655360,
      max_pixels: 8294400,
      max_aspect_ratio: 3,
    },
  }));
}

export function isReviewedOpenAiImageModel(modelId: string): boolean {
  return reviewedConfigurations.has(modelId);
}

/** Describes the dimensions enforced by this adapter, independently of remote availability. */
export function openAiImageConfigurationFor(modelId: string): ImageGenerationConstraints {
  return reviewedConfigurations.get(modelId) ?? standardConfiguration;
}

export const openAiImageConfiguration = openAiImageConfigurationFor("gpt-image-2");

function parseConfiguration(value: ImageGenerationConstraints): ImageGenerationConstraints {
  const configuration = imageGenerationConstraintsSchema.parse(value);
  const { dimensions } = configuration;
  if (dimensions.kind === "sizes") {
    dimensions.sizes.forEach((size) => Object.freeze(size));
    Object.freeze(dimensions.sizes);
  }
  Object.freeze(dimensions);
  return Object.freeze(configuration);
}

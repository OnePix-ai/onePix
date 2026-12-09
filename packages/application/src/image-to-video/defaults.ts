import {
  imageToVideoDraftInputSchema,
  imageToVideoInputSchema,
  type ImageToVideoInputV2,
} from "./contracts.js";

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

export function createImageToVideoInput(value: unknown): ImageToVideoInputV2 {
  const draft = imageToVideoDraftInputSchema.parse(value);
  return deepFreeze(imageToVideoInputSchema.parse({
    height: 720,
    images: draft.images,
    ...(draft.media === undefined ? {} : { media: draft.media }),
    parameters: draft.parameters ?? {},
    prompt: draft.prompt.trim(),
    schema_version: 2,
    selection: draft.selection,
    width: 1_280,
  }));
}

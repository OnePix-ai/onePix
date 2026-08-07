import {
  actionTransferDraftInputSchema,
  actionTransferInputSchema,
  type ActionTransferInputV1,
} from "./contracts.js";

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

export function createActionTransferInput(value: unknown): ActionTransferInputV1 {
  const draft = actionTransferDraftInputSchema.parse(value);
  return deepFreeze(actionTransferInputSchema.parse({
    character_image: draft.character_image,
    height: 720,
    parameters: draft.parameters ?? {},
    prompt: draft.prompt.trim(),
    reference_video: draft.reference_video,
    schema_version: 1,
    selection: draft.selection,
    width: 1_280,
  }));
}

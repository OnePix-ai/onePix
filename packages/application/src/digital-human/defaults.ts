import { normalizeSpeechInput } from "../speech.js";
import {
  digitalHumanDraftInputSchema,
  digitalHumanInputSchema,
  type DigitalHumanInputV2,
} from "./contracts.js";

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

export function createDigitalHumanInput(
  draftValue: unknown,
): DigitalHumanInputV2 {
  const draft = digitalHumanDraftInputSchema.parse(draftValue);
  const shared = {
    character: draft.character,
    schema_version: 2 as const,
    speech: normalizeSpeechInput(draft.speech),
    text_selection: draft.text_selection,
    user_direction: draft.user_direction?.trim() ?? "",
    video: {
      parameters: draft.video.parameters ?? {},
      selection: draft.video.selection,
    },
  };
  const normalized = draft.mode === "product"
    ? {
      ...shared,
      mode: "product" as const,
      presenter: {
        parameters: draft.presenter.parameters ?? {},
        selection: draft.presenter.selection,
      },
      product: draft.product,
      product_name: draft.product_name?.trim() ?? "",
      script: draft.script?.trim() ?? "",
    }
    : {
      ...shared,
      mode: "custom" as const,
      script: draft.script.trim(),
    };
  return deepFreeze(digitalHumanInputSchema.parse(normalized));
}

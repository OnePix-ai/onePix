import {
  legacyCapabilitySelectionSchema,
  type LegacyCapabilitySelection,
} from "../capability-legacy.js";
import { normalizeLegacySpeechInput } from "../speech.js";
import {
  digitalHumanDraftInputSchema,
  digitalHumanInputSchema,
  type DigitalHumanInputV1,
} from "./contracts.js";

export interface CreateDigitalHumanInputOptions {
  readonly defaultPresenter: LegacyCapabilitySelection;
  readonly defaultVideo: LegacyCapabilitySelection;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

export function createDigitalHumanInput(
  draftValue: unknown,
  options: CreateDigitalHumanInputOptions,
): DigitalHumanInputV1 {
  const defaultPresenter = legacyCapabilitySelectionSchema.parse(options.defaultPresenter);
  const defaultVideo = legacyCapabilitySelectionSchema.parse(options.defaultVideo);
  const draft = digitalHumanDraftInputSchema.parse(draftValue);
  const shared = {
    character: draft.character,
    schema_version: 1 as const,
    speech: normalizeLegacySpeechInput(draft.speech),
    user_direction: draft.user_direction?.trim() ?? "",
    video: {
      parameters: draft.video?.parameters ?? {},
      selection: draft.video?.selection ?? defaultVideo,
    },
  };
  const normalized = draft.mode === "product"
    ? {
      ...shared,
      mode: "product" as const,
      presenter: {
        parameters: draft.presenter?.parameters ?? {},
        selection: draft.presenter?.selection ?? defaultPresenter,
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

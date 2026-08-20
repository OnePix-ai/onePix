import type { ProviderProfileId } from "@onepix/domain";

import {
  capabilitySelectionSchema,
  type CapabilitySelection,
} from "../capability.js";
import { resolveLegacyCapabilitySelection } from "../capability-compatibility.js";
import {
  digitalHumanInputSchema,
  type DigitalHumanInputV2,
} from "./contracts.js";
import {
  legacyDigitalHumanInputSchema,
  type LegacyDigitalHumanInputV1,
} from "./legacy.js";

interface RetainedModel {
  readonly capabilities: readonly string[];
  readonly model_id: string;
  readonly verified: boolean;
}

interface RetainedProfile {
  readonly enabled: boolean;
  readonly models: readonly RetainedModel[];
  readonly profile_id: ProviderProfileId;
  readonly provider_id: string;
}

export interface DigitalHumanV1RetainedSnapshot {
  readonly defaults: {
    readonly speech?: CapabilitySelection | undefined;
    readonly text?: CapabilitySelection | undefined;
  };
  readonly profiles: readonly RetainedProfile[];
}

export function recoverDigitalHumanInputV1(
  value: unknown,
  snapshot: DigitalHumanV1RetainedSnapshot,
): DigitalHumanInputV2 {
  const legacy = legacyDigitalHumanInputSchema.parse(value);
  const common = {
    character: legacy.character,
    schema_version: 2 as const,
    speech: recoverSpeech(legacy.speech, snapshot),
    text_selection: resolveDefault(snapshot, "text"),
    user_direction: legacy.user_direction,
    video: {
      parameters: legacy.video.parameters,
      selection: resolveLegacyCapabilitySelection(
        legacy.video.selection,
        snapshot,
        "video",
      ),
    },
  };
  const recovered = legacy.mode === "product"
    ? {
      ...common,
      mode: "product" as const,
      presenter: {
        parameters: legacy.presenter.parameters,
        selection: resolveLegacyCapabilitySelection(
          legacy.presenter.selection,
          snapshot,
          "image",
        ),
      },
      product: legacy.product,
      product_name: legacy.product_name,
      script: legacy.script,
    }
    : {
      ...common,
      mode: "custom" as const,
      script: legacy.script,
    };
  return deepFreeze(digitalHumanInputSchema.parse(recovered));
}

function recoverSpeech(
  speech: LegacyDigitalHumanInputV1["speech"],
  snapshot: DigitalHumanV1RetainedSnapshot,
) {
  const selection = speech.mode === "workflow"
    ? resolveLegacyCapabilitySelection(speech.selection, snapshot, "speech")
    : resolveDefault(snapshot, "speech");
  return {
    mode: speech.mode === "workflow" ? "workflow" as const : "direct" as const,
    reference_audio: speech.reference_audio,
    selection,
    speed: speech.speed,
    voice_id: speech.voice_id,
  };
}

function resolveDefault(
  snapshot: DigitalHumanV1RetainedSnapshot,
  capability: "speech" | "text",
): CapabilitySelection {
  const selection = snapshot.defaults[capability];
  if (selection === undefined) throw new Error("UNRESOLVED_LEGACY_SELECTION");
  return resolveLegacyCapabilitySelection(
    legacySelection(selection),
    snapshot,
    capability,
  );
}

function legacySelection(value: CapabilitySelection) {
  const selection = capabilitySelectionSchema.parse(value);
  return Object.freeze({
    model_id: selection.model_id,
    provider_id: selection.provider_id,
    ...(selection.workflow_id === undefined
      ? {}
      : { workflow_id: selection.workflow_id }),
  });
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

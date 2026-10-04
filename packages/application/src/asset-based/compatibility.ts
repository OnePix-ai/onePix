import type { ProviderProfileId } from "@onepix/domain";

import {
  capabilitySelectionSchema,
  type CapabilitySelection,
} from "../capability.js";
import { resolveLegacyCapabilitySelection } from "../capability-compatibility.js";
import type { LegacyNormalizedSpeechInput } from "../speech.js";
import {
  assetBasedInputSchema,
  type AssetBasedInputV2,
} from "./contracts.js";
import { legacyAssetBasedInputSchema } from "./legacy.js";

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

export interface AssetBasedV1RetainedSnapshot {
  readonly defaults: {
    readonly speech?: CapabilitySelection | undefined;
    readonly text?: CapabilitySelection | undefined;
  };
  readonly profiles: readonly RetainedProfile[];
}

export function recoverAssetBasedInputV1(
  value: unknown,
  snapshot: AssetBasedV1RetainedSnapshot,
): AssetBasedInputV2 {
  const legacy = legacyAssetBasedInputSchema.parse(value);
  const animation = legacy.animation.mode === "provider"
    ? {
      mode: "provider" as const,
      parameters: legacy.animation.parameters,
      selection: resolveLegacyCapabilitySelection(
        legacy.animation.selection,
        snapshot,
        "video",
      ),
    }
    : { mode: "none" as const };
  const recovered = assetBasedInputSchema.parse({
    analysis_selection: resolveLegacyCapabilitySelection(
      legacy.analysis,
      snapshot,
      "vision",
    ),
    animation,
    assets: legacy.assets,
    bgm: legacy.bgm,
    execution: legacy.execution,
    intent: legacy.intent,
    schema_version: 2,
    speech: recoverSpeech(legacy.speech, snapshot),
    target_duration_seconds: legacy.target_duration_seconds,
    template: legacy.template,
    template_params: legacy.template_params,
    text_selection: resolveDefault(snapshot, "text"),
    title: legacy.title,
    video_fps: legacy.video_fps,
  });
  return deepFreeze(recovered);
}

function recoverSpeech(
  speech: LegacyNormalizedSpeechInput,
  snapshot: AssetBasedV1RetainedSnapshot,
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
  snapshot: AssetBasedV1RetainedSnapshot,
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

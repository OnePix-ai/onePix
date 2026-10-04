import type { ProviderProfileId } from "@onepix/domain";

import {
  capabilitySelectionSchema,
  type CapabilitySelection,
} from "./capability.js";
import { legacyCapabilitySelectionSchema } from "./capability-legacy.js";

interface LegacySelectionModel {
  readonly capabilities: readonly string[];
  readonly model_id: string;
  readonly verified: boolean;
}

interface LegacySelectionProfile {
  readonly enabled: boolean;
  readonly models: readonly LegacySelectionModel[];
  readonly profile_id: ProviderProfileId;
  readonly provider_id: string;
}

interface LegacySelectionSnapshot {
  readonly profiles: readonly LegacySelectionProfile[];
}

export function resolveLegacyCapabilitySelection(
  value: unknown,
  snapshot: LegacySelectionSnapshot,
  capability:
    | "image"
    | "speech"
    | "text"
    | "transcription"
    | "video"
    | "vision"
    | "workflow",
): CapabilitySelection {
  const selection = legacyCapabilitySelectionSchema.parse(value);
  const requiredCapability = selection.workflow_id === undefined
    ? capability
    : "workflow";
  const matches = snapshot.profiles.flatMap((profile) =>
    profile.enabled && profile.provider_id === selection.provider_id
      ? profile.models
        .filter((model) =>
          model.model_id === selection.model_id &&
          model.verified &&
          model.capabilities.includes(requiredCapability)
        )
        .map(() => profile.profile_id)
      : []
  );
  if (matches.length === 0) {
    throw new Error("UNRESOLVED_LEGACY_SELECTION");
  }
  if (matches.length !== 1) {
    throw new Error("AMBIGUOUS_LEGACY_SELECTION");
  }
  return Object.freeze(capabilitySelectionSchema.parse({
    ...selection,
    profile_id: matches[0],
  })) as CapabilitySelection;
}

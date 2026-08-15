import type { ProviderProfileId } from "@onepix/domain";

import { resolveLegacyCapabilitySelection } from "../capability-compatibility.js";
import {
  actionTransferInputSchema,
  type ActionTransferInputV2,
} from "./contracts.js";
import { legacyActionTransferInputSchema } from "./legacy.js";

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

export interface ActionTransferV1RetainedSnapshot {
  readonly profiles: readonly RetainedProfile[];
}

export function recoverActionTransferInputV1(
  value: unknown,
  snapshot: ActionTransferV1RetainedSnapshot,
): ActionTransferInputV2 {
  const legacy = legacyActionTransferInputSchema.parse(value);
  return deepFreeze(actionTransferInputSchema.parse({
    ...legacy,
    schema_version: 2,
    selection: resolveLegacyCapabilitySelection(
      legacy.selection,
      snapshot,
      "video",
    ),
  }));
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

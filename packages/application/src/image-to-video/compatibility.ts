import type { ProviderProfileId } from "@onepix/domain";

import { resolveLegacyCapabilitySelection } from "../capability-compatibility.js";
import {
  imageToVideoInputSchema,
  type ImageToVideoInputV2,
} from "./contracts.js";
import { legacyImageToVideoInputSchema } from "./legacy.js";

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

export interface ImageToVideoV1RetainedSnapshot {
  readonly profiles: readonly RetainedProfile[];
}

export function recoverImageToVideoInputV1(
  value: unknown,
  snapshot: ImageToVideoV1RetainedSnapshot,
): ImageToVideoInputV2 {
  const legacy = legacyImageToVideoInputSchema.parse(value);
  return deepFreeze(imageToVideoInputSchema.parse({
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

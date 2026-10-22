import type { ProviderModelCapabilityProbeResultV1 } from "@onepix/contracts";
import type { ProviderConfigSnapshot, SafeProviderProfileV4 } from "@onepix/model-ports";
import { verifyModelJsonObjectCapability, type LlmAdapterDependencies } from "@onepix/provider-adapters";

/** Native exact-selection closure. The public host accepts only profile/model IDs. */
export function createUtilityModelCapabilityProbe(profile: SafeProviderProfileV4, snapshot: ProviderConfigSnapshot, dependencies: LlmAdapterDependencies): (modelId: string, signal: AbortSignal) => Promise<ProviderModelCapabilityProbeResultV1> {
  return async (modelId, signal) => {
    const matches = profile.models.filter((model) => model.model_id === modelId);
    if (matches.length !== 1 || matches[0]!.catalog_status === "pending") throw new TypeError("Capability probe selection is invalid");
    const observation = await verifyModelJsonObjectCapability(profile, matches[0]!, dependencies, signal);
    return Object.freeze({ schema_version: 1, profile_id: profile.profile_id, model_id: modelId, snapshot_id: snapshot.snapshot_id, observation });
  };
}

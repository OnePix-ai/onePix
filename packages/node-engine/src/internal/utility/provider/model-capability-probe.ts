import type { ProviderModelCapabilityProbeResultV1 } from "@onepix/contracts";
import { textOutputTokenAllowance, type ProviderConfigSnapshot, type SafeProviderProfileV4, type TextExecutionConfigV1 } from "@onepix/model-ports";
import { modelCapabilityFingerprint, verifyModelJsonObjectCapability, verifyModelVisionCapability, type LlmAdapterDependencies } from "@onepix/provider-adapters";

/** Native exact-selection closure. The public host accepts only profile/model IDs. */
export function createUtilityModelCapabilityProbe(
  profile: SafeProviderProfileV4,
  snapshot: ProviderConfigSnapshot,
  dependencies: LlmAdapterDependencies,
) {
  return async (
    modelId: string,
    signal: AbortSignal,
    executionConfig?: TextExecutionConfigV1,
    verifyVision?: boolean,
    reuseVerified?: boolean,
  ): Promise<ProviderModelCapabilityProbeResultV1> => {
    const matches = profile.models.filter((model) => model.model_id === modelId);
    const model = matches[0];
    if (matches.length !== 1 || !model || model.catalog_status === "pending") throw new TypeError("Capability probe selection is invalid");
    const probeVision = verifyVision === true &&
      (executionConfig === undefined || executionConfig.protocol === "chat-completions" && executionConfig.response_format === "json");
    const planningConfig = executionConfig === undefined ? undefined : {
      ...executionConfig,
      max_output_tokens: textOutputTokenAllowance(executionConfig.max_output_tokens ?? 32768, model.context_window_tokens),
    };
    const fingerprint = probeVision && reuseVerified ? modelCapabilityFingerprint(profile, model, planningConfig) : undefined;
    const cachedPlanning = fingerprint === undefined ? undefined : model.capability_observations?.find(observation =>
      observation.feature === "json_object" && observation.source === "probe" &&
      observation.state !== "unknown" && observation.execution_fingerprint === fingerprint);
    const [planning, vision] = await Promise.allSettled([
      cachedPlanning ?? verifyModelJsonObjectCapability(profile, model, dependencies, signal, planningConfig),
      probeVision ? verifyModelVisionCapability(profile, model, dependencies, signal) : undefined,
    ]);
    if (planning.status === "rejected") throw planning.reason;
    // A failed optional probe cannot discard a valid planning decision.
    const vision_observation = vision.status === "fulfilled" ? vision.value : undefined;
    return Object.freeze({
      schema_version: 1,
      profile_id: profile.profile_id,
      model_id: modelId,
      snapshot_id: snapshot.snapshot_id,
      observation: planning.value,
      ...(vision_observation === undefined ? {} : { vision_observation }),
    });
  };
}

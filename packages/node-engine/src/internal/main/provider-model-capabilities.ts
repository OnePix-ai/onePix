import {
  modelCapabilityObservationV1Schema,
  type ModelCapabilityObservationV1,
  type ModelDescriptor,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  modelCapabilityFingerprint,
  normalizeModelCapabilityEvidence,
  resolveModelCapability,
} from "@onepix/provider-adapters";

/** Catalog discovery may replace descriptions, but cannot supply native probe proof. */
export function mergeModelCapabilityEvidence(
  current: SafeProviderProfileV4,
  models: readonly ModelDescriptor[],
): SafeProviderProfileV4 {
  const previousModels = new Map(current.models.map((model) => [model.model_id, model]));
  const merged = normalizeModelCapabilityEvidence({
    ...current,
    models: models.map(({ capability_observations: _untrusted, ...model }) => {
      const previous = previousModels.get(model.model_id);
      return { ...model, ...(previous?.reasoning_capability === undefined ? {} : { reasoning_capability: previous.reasoning_capability }), ...(previous?.context_window_tokens === undefined ? {} : { context_window_tokens: previous.context_window_tokens }), ...(previous?.capability_observations === undefined ? {} : { capability_observations: previous.capability_observations }) };
    }),
  });
  return { ...merged, models: merged.models.map((model) => promoteVerifiedText(merged, model)) };
}

export function applyModelCapabilityObservation(
  profile: SafeProviderProfileV4,
  modelId: string,
  value: ModelCapabilityObservationV1,
): SafeProviderProfileV4 {
  const observation = modelCapabilityObservationV1Schema.parse(value);
  const matching = profile.models.filter((model) => model.model_id === modelId);
  const model = matching[0];
  if (matching.length !== 1 || model === undefined ||
      (observation.feature !== "json_object" && observation.feature !== "vision") || observation.source !== "probe" ||
      observation.state === "unknown" ||
      (observation.feature === "vision" && (observation.execution_config !== undefined ||
        observation.reason !== (observation.state === "supported" ? "verified-image-input" : "unsupported-image-input"))) ||
      observation.execution_fingerprint !== modelCapabilityFingerprint(profile, model, observation.execution_config)) {
    throw new TypeError("Provider capability observation is invalid");
  }
  const next = normalizeModelCapabilityEvidence({
    ...profile,
    models: profile.models.map((entry) => entry.model_id !== modelId ? entry : {
      ...entry,
      capability_observations: [
        ...(entry.capability_observations ?? []).filter((item) => item.feature !== observation.feature || item.execution_fingerprint !== observation.execution_fingerprint),
        observation,
      ],
    }),
  });
  return { ...next, models: next.models.map((entry) => promoteVerifiedText(next, entry)) };
}

function promoteVerifiedText(profile: SafeProviderProfileV4, model: ModelDescriptor): ModelDescriptor {
  if (resolveModelCapability(profile, model, "json_object") !== "supported") return model;
  return {
    ...model,
    capabilities: model.capabilities.includes("text") ? model.capabilities : [...model.capabilities, "text"],
    input_modalities: model.input_modalities.includes("text") ? model.input_modalities : [...model.input_modalities, "text"],
    output_modalities: model.output_modalities.includes("text") ? model.output_modalities : [...model.output_modalities, "text"],
  };
}

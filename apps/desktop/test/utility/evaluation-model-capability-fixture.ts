import {
  safeProviderProfileV4Schema,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import { modelCapabilityFingerprint } from "@onepix/provider-adapters";

/** A complete saved execution binding with a deterministic prior native JSON probe. */
export function provenEvaluationProfile(value: SafeProviderProfileV4): SafeProviderProfileV4 {
  const profile = safeProviderProfileV4Schema.parse(value);
  return {
    ...profile,
    models: profile.models.map((model) => ({
      ...model,
      capability_observations: [{
        schema_version: 1,
        feature: "json_object",
        state: "supported",
        source: "probe",
        execution_fingerprint: modelCapabilityFingerprint(profile, model),
        observed_at: "2026-10-22T00:00:00.000Z",
        reason: "verified-json-object",
      }],
    })),
  };
}

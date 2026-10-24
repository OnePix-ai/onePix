import type { SafeProviderProfileV4, TextExecutionConfigV1 } from "@onepix/model-ports";
import { modelCapabilityFingerprint } from "../../src/capabilities/evidence.js";

/** Models a prior native probe for adapter output-validation regressions. */
export function withJsonObjectEvidence(profile: SafeProviderProfileV4, execution_config?: TextExecutionConfigV1): SafeProviderProfileV4 {
  return { ...profile, models: profile.models.map((model) => ({ ...model, capability_observations: [{
    schema_version: 1, ...(execution_config === undefined ? {} : { execution_config }), feature: "json_object", state: "supported", source: "probe",
    execution_fingerprint: modelCapabilityFingerprint(profile, model, execution_config), observed_at: "2026-10-22T00:00:00.000Z", reason: "verified-json-object",
  }] })) };
}

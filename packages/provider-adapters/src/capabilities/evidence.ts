import { createHash } from "node:crypto";

import {
  adapterIdentitySchema,
  credentialRefSchema,
  providerCredentialKindSchema,
  providerEndpointSchema,
  providerIdSchema,
  providerProfileConfigSchema,
  providerProfileIdSchema,
  providerTemplateIdSchema,
  type ModelCapabilityFeature,
  type ModelCapabilityState,
  type ModelDescriptor,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import { z } from "zod";

import { canonicalProviderJson } from "../core/canonical-json.js";
import {
  pinLlmModel,
  pinLlmProfile,
  snapshotLlmData,
} from "../llm/runtime-snapshot.js";

/** Version both the implemented execution protocol and the fixed verification contract. */
const EXECUTION_CONTRACT = "onepix-chat-json-object-v1";
const BINDING_FIELDS = [
  "adapter", "config", "credential_kind", "credential_ref", "credential_required",
  "endpoint", "profile_id", "provider_id", "template_id", "template_version",
] as const;
const executionBindingSchema = z.object({
  adapter: adapterIdentitySchema,
  config: providerProfileConfigSchema,
  credential_kind: providerCredentialKindSchema,
  credential_ref: credentialRefSchema.optional(),
  credential_required: z.literal(false).optional(),
  endpoint: providerEndpointSchema,
  profile_id: providerProfileIdSchema,
  provider_id: providerIdSchema,
  template_id: providerTemplateIdSchema,
  template_version: z.number().int().safe().positive(),
}).strict();
type ExecutionBinding = z.infer<typeof executionBindingSchema>;

export function modelCapabilityFingerprint(
  profileValue: SafeProviderProfileV4,
  modelValue: ModelDescriptor,
): string {
  return fingerprintForBinding(pinExecutionBinding(profileValue), pinLlmModel(modelValue));
}

export function resolveModelCapability(
  profile: SafeProviderProfileV4,
  modelValue: ModelDescriptor,
  feature: ModelCapabilityFeature,
): ModelCapabilityState {
  const model = pinLlmModel(modelValue);
  const observation = model.capability_observations?.find((entry) =>
    entry.feature === feature
  );
  if (observation === undefined) return "unknown";
  return observation.execution_fingerprint === fingerprintForBinding(pinExecutionBinding(profile), model)
    ? observation.state
    : "unknown";
}

/** Produces current state only; retained snapshots and caller descriptors remain intact. */
export function normalizeModelCapabilityEvidence(
  profileValue: SafeProviderProfileV4,
): SafeProviderProfileV4 {
  const profile = pinLlmProfile(profileValue);
  const binding = pinExecutionBinding(profile);
  const models = profile.models.map((model) => {
    const { capability_observations: previous, ...descriptor } = model;
    if (!previous?.length) return Object.freeze(descriptor);
    const fingerprint = fingerprintForBinding(binding, model);
    const observations = previous.filter((observation) =>
      observation.execution_fingerprint === fingerprint
    );
    return Object.freeze(observations.length
      ? { ...descriptor, capability_observations: Object.freeze(observations) }
      : descriptor);
  });
  // Every nested source value was pinned once above; only these containers are new.
  return Object.freeze({ ...profile, models: Object.freeze(models) });
}

/** Snapshot only consumed binding fields; catalog size must not affect a target digest. */
function pinExecutionBinding(profileValue: SafeProviderProfileV4): ExecutionBinding {
  try {
    if (profileValue === null || typeof profileValue !== "object" || Array.isArray(profileValue)) {
      throw new TypeError();
    }
    const prototype = Object.getPrototypeOf(profileValue);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError();
    const projected: Record<string, unknown> = Object.create(null);
    for (const name of BINDING_FIELDS) {
      const field = Object.getOwnPropertyDescriptor(profileValue, name);
      if (field === undefined) continue;
      if (!("value" in field) || !field.enumerable) throw new TypeError();
      projected[name] = field.value;
    }
    return executionBindingSchema.parse(snapshotLlmData(projected));
  } catch {
    throw new TypeError("Model capability execution binding is invalid");
  }
}

function fingerprintForBinding(profile: ExecutionBinding, model: ModelDescriptor): string {
  // The custom chat adapter consumes only base_path from its open-ended config.
  const config = profile.template_id === "openai-compatible"
    ? { base_path: profile.config.base_path ?? "/v1" }
    : profile.config;
  return createHash("sha256").update(canonicalProviderJson({
    execution_contract: EXECUTION_CONTRACT,
    profile_id: profile.profile_id,
    provider_id: profile.provider_id,
    adapter: profile.adapter,
    template_id: profile.template_id,
    template_version: profile.template_version,
    endpoint: profile.endpoint,
    config,
    credential_kind: profile.credential_kind,
    credential_ref: profile.credential_ref ?? null,
    credential_required: profile.credential_required ?? true,
    model: {
      model_id: model.model_id,
      version: model.version,
      provider_id: model.provider_id,
      adapter: model.adapter,
    },
  }), "utf8").digest("hex");
}

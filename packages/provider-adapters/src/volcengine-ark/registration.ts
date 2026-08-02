import {
  safeProviderProfileSchema,
  type ModelDescriptor,
  type SafeProviderProfile,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import type { ProviderAdapterContext, ProviderAdapterRegistration } from "../core/registry.js";
import {
  directMediaModelBindingMatchesModel,
  verifyDirectMediaModelBinding,
  type DirectMediaModelBinding,
} from "../direct-media/index.js";
import {
  SeedreamImageAdapter,
  type SeedreamImageAdapterDependencies,
} from "./image-adapter.js";
import { seedreamImageParameterValidator } from "./schemas.js";

const ADAPTER = { id: "volcengine-ark-media", version: "1.0.0" } as const;
const MODEL_ID = "doubao-seedream-5-0-260128";
const MODEL_VERSION = "260128";

export type VolcengineArkRegistration = ProviderAdapterRegistration;
export type VolcengineArkRegistrationDependencies = Omit<
  SeedreamImageAdapterDependencies,
  "concurrency" | "snapshot_id"
>;

export function createVolcengineArkRegistration(
  profile: SafeProviderProfile,
  bindings: readonly DirectMediaModelBinding[],
  dependencies: VolcengineArkRegistrationDependencies,
): VolcengineArkRegistration {
  assertDependencies(dependencies);
  const pinnedBindings = pinBindings(bindings);
  const pinnedProfile = pinProfile(profile, pinnedBindings);
  const profileJson = canonicalProviderJson(pinnedProfile);
  const pinnedDependencies = Object.freeze({ ...dependencies });

  return Object.freeze({
    connection: Object.freeze({ mode: "local-validation" as const }),
    createImage(model: ModelDescriptor, context: ProviderAdapterContext) {
      assertOperational(context.profile, model, pinnedProfile, pinnedBindings, profileJson);
      const binding = pinnedBindings.find((entry) => entry.protocol.model_id === model.model_id);
      if (binding === undefined) throw invalidRegistration();
      return new SeedreamImageAdapter(context.profile, model, binding, {
        ...pinnedDependencies,
        concurrency: context.concurrency,
        snapshot_id: context.snapshot_id,
      });
    },
    descriptor: Object.freeze({
      adapter: ADAPTER,
      capabilities: Object.freeze(["image"] as const),
      config_schema_version: 1 as const,
      display_name: pinnedProfile.display_name,
      provider_id: pinnedProfile.provider_id,
      transport_kinds: Object.freeze(["https"] as const),
    }),
    directMediaBindings: pinnedBindings,
    dispose() {},
    models: pinnedProfile.models,
  });
}

function assertDependencies(dependencies: VolcengineArkRegistrationDependencies): void {
  if (
    dependencies === null || typeof dependencies !== "object" ||
    dependencies.clock === null || typeof dependencies.clock !== "object" ||
    typeof dependencies.clock.now !== "function" ||
    dependencies.media === null || typeof dependencies.media !== "object" ||
    dependencies.materializer === null || typeof dependencies.materializer !== "object" ||
    dependencies.resources === null || typeof dependencies.resources !== "object"
  ) throw invalidRegistration();
}

function pinBindings(bindings: readonly DirectMediaModelBinding[]): readonly DirectMediaModelBinding[] {
  try {
    if (bindings.length !== 1) throw invalidRegistration();
    return Object.freeze(bindings.map((binding) => verifyDirectMediaModelBinding(binding)));
  } catch {
    throw invalidRegistration();
  }
}

function pinProfile(
  profile: SafeProviderProfile,
  bindings: readonly DirectMediaModelBinding[],
): SafeProviderProfile {
  try {
    const parsed = safeProviderProfileSchema.parse(profile) as SafeProviderProfile;
    if (
      parsed.adapter.id !== ADAPTER.id ||
      parsed.adapter.version !== ADAPTER.version ||
      parsed.provider_id !== "volcengine-ark" ||
      parsed.endpoint.kind !== "https" ||
      parsed.credential_kind !== "bearer" ||
      parsed.credential_ref === undefined ||
      parsed.models.length !== 1 ||
      !validModel(parsed, parsed.models[0]!, bindings)
    ) throw invalidRegistration();
    return freezeValue(parsed) as SafeProviderProfile;
  } catch {
    throw invalidRegistration();
  }
}

function validModel(
  profile: SafeProviderProfile,
  model: ModelDescriptor,
  bindings: readonly DirectMediaModelBinding[],
): boolean {
  const binding = bindings.find((entry) => entry.protocol.model_id === model.model_id);
  return (
    model.adapter.id === ADAPTER.id &&
    model.adapter.version === ADAPTER.version &&
    model.provider_id === profile.provider_id &&
    model.model_id === MODEL_ID &&
    model.version === MODEL_VERSION &&
    canonicalProviderJson(model.capabilities) === canonicalProviderJson(["image"]) &&
    canonicalProviderJson(model.input_modalities) === canonicalProviderJson(["text", "image"]) &&
    canonicalProviderJson(model.output_modalities) === canonicalProviderJson(["image"]) &&
    model.verified &&
    canonicalProviderJson(model.parameter_schema) === canonicalProviderJson(seedreamImageParameterValidator.parameter_schema) &&
    binding !== undefined &&
    directMediaModelBindingMatchesModel(binding, model) &&
    binding.protocol.capability === "image" &&
    binding.protocol.operation === "ark-image" &&
    binding.protocol.output_policy === "base64-only" &&
    binding.protocol.protocol === "ark-image-v3-sync" &&
    binding.protocol.version === "1.0.0" &&
    binding.protocol.submission === "synchronous" &&
    !binding.protocol.supports_cancel &&
    canonicalProviderJson(binding.protocol.input_roles) === canonicalProviderJson(["reference_image"])
  );
}

function assertOperational(
  profile: SafeProviderProfile,
  model: ModelDescriptor,
  pinnedProfile: SafeProviderProfile,
  bindings: readonly DirectMediaModelBinding[],
  profileJson: string,
): void {
  try {
    const parsed = safeProviderProfileSchema.parse(profile) as SafeProviderProfile;
    if (
      canonicalProviderJson(parsed) !== profileJson ||
      !pinnedProfile.models.some((entry) => canonicalProviderJson(entry) === canonicalProviderJson(model)) ||
      !validModel(parsed, model, bindings)
    ) throw invalidRegistration();
  } catch {
    throw invalidRegistration();
  }
}

function invalidRegistration(): TypeError {
  return new TypeError("Volcengine Ark registration configuration is invalid");
}

function freezeValue(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(freezeValue));
  if (value !== null && typeof value === "object") {
    return Object.freeze(Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, freezeValue(nested)]),
    ));
  }
  return value;
}

import {
  directVideoConfigurationSchema,
  type DirectVideoConfiguration,
  modelDescriptorSchema,
  providerProfileIdSchema,
  type ModelDescriptor,
  type ProviderProfileId,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import {
  verifyDirectMediaProtocolBinding,
  type DirectMediaCapability,
  type DirectMediaProtocolBinding,
} from "./contracts.js";
import {
  isDirectMediaParameterValidator,
  type DirectMediaParameterValidator,
} from "./parameters.js";

export interface DirectMediaModelBinding {
  readonly directVideo?: DirectVideoConfiguration;
  readonly parameters: DirectMediaParameterValidator;
  readonly profile_id: ProviderProfileId;
  readonly protocol: DirectMediaProtocolBinding;
}

export interface CreateDirectMediaModelBindingInput {
  readonly model: ModelDescriptor;
  readonly directVideo?: DirectVideoConfiguration;
  readonly parameters: DirectMediaParameterValidator;
  readonly profile_id: ProviderProfileId;
  readonly protocol: DirectMediaProtocolBinding;
}

export function createDirectMediaModelBinding(
  input: CreateDirectMediaModelBindingInput,
): DirectMediaModelBinding {
  const binding = verifyDirectMediaModelBinding({
    ...(input.directVideo === undefined ? {} : {directVideo:input.directVideo}),
    parameters: input.parameters,
    profile_id: input.profile_id,
    protocol: input.protocol,
  });
  if (!directMediaModelBindingMatchesModel(binding, input.profile_id, input.model)) {
    throw new TypeError("Direct media model binding is invalid");
  }
  return binding;
}

export function verifyDirectMediaModelBinding(value: unknown): DirectMediaModelBinding {
  if (
    value === null ||
    typeof value !== "object" ||
    !hasExactKeys(value, Object.hasOwn(value,"directVideo") ? ["parameters", "profile_id", "protocol", "directVideo"] : ["parameters", "profile_id", "protocol"])
  ) {
    throw new TypeError("Direct media model binding is invalid");
  }
  const candidate = value as {
    readonly parameters?: unknown;
    readonly profile_id?: unknown;
    readonly protocol?: unknown;
    readonly directVideo?: unknown;
  };
  if (!isDirectMediaParameterValidator(candidate.parameters)) {
    throw new TypeError("Direct media model binding is invalid");
  }
  const protocol = verifyDirectMediaProtocolBinding(candidate.protocol);
  const directVideo = Object.hasOwn(candidate, "directVideo") ? directVideoConfigurationSchema.parse(candidate.directVideo) : undefined;
  if (directVideo) {
    if (protocol.capability !== "video" ||
        (directVideo.max_reference_videos ?? 0) > 0 && !protocol.input_roles.includes("reference_video") ||
        directVideo.max_reference_images > 0 && !protocol.input_roles.includes("reference_image") ||
        directVideo.max_reference_audio > 0 && !protocol.input_roles.includes("reference_audio")) throw new TypeError("Invalid direct video configuration for protocol");
    for (const size of directVideo.output_sizes) Object.freeze(size);
    Object.freeze(directVideo.output_sizes);
    Object.freeze(directVideo);
  }
  return Object.freeze({
    ...(directVideo === undefined ? {} : {directVideo}),
    parameters: candidate.parameters,
    profile_id: providerProfileIdSchema.parse(candidate.profile_id),
    protocol,
  });
}

export function directMediaModelBindingMatchesModel(
  bindingValue: DirectMediaModelBinding,
  profileIdValue: ProviderProfileId,
  modelValue: ModelDescriptor,
): boolean {
  try {
    const binding = verifyDirectMediaModelBinding(bindingValue);
    const profileId = providerProfileIdSchema.parse(profileIdValue);
    const model = modelDescriptorSchema.parse(modelValue) as ModelDescriptor;
    return (
      binding.profile_id === profileId &&
      binding.protocol.provider_id === model.provider_id &&
      binding.protocol.model_id === model.model_id &&
      binding.protocol.model_version === model.version &&
      binding.protocol.adapter.id === model.adapter.id &&
      binding.protocol.adapter.version === model.adapter.version &&
      model.capabilities.includes(binding.protocol.capability) &&
      canonicalProviderJson(binding.parameters.parameter_schema) ===
        canonicalProviderJson(model.parameter_schema)
    );
  } catch {
    return false;
  }
}

export function directMediaModelBindingKey(bindingValue: DirectMediaModelBinding): string {
  const binding = verifyDirectMediaModelBinding(bindingValue);
  return directMediaModelBindingIdentityKey(
    binding.profile_id,
    binding.protocol.provider_id,
    binding.protocol.model_id,
    binding.protocol.model_version,
    binding.protocol.adapter,
    binding.protocol.capability,
  );
}

export function directMediaModelBindingKeyForModel(
  profileId: ProviderProfileId,
  model: ModelDescriptor,
  capability: DirectMediaCapability,
): string {
  return directMediaModelBindingIdentityKey(
    profileId,
    model.provider_id,
    model.model_id,
    model.version,
    model.adapter,
    capability,
  );
}

function directMediaModelBindingIdentityKey(
  profileId: string,
  providerId: string,
  modelId: string,
  modelVersion: string,
  adapter: { readonly id: string; readonly version: string },
  capability: DirectMediaCapability,
): string {
  return [
    profileId,
    providerId,
    modelId,
    modelVersion,
    adapter.id,
    adapter.version,
    capability,
  ].join("\u0000");
}

function hasExactKeys(value: object, expected: readonly string[]): boolean {
  const keys = Reflect.ownKeys(value);
  return keys.length === expected.length &&
    expected.every((key) => keys.includes(key));
}

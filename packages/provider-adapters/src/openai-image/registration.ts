import {
  safeProviderProfileV4Schema,
  type ImageGenerationConstraints,
  type ModelDescriptor,
  type ProductionCapabilityV1,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import type {
  ProviderAdapterContext,
  ProviderAdapterRegistration,
} from "../core/registry.js";
import {
  createDirectMediaModelBinding,
  createDirectMediaProtocolBinding,
  directMediaModelBindingMatchesModel,
  verifyDirectMediaModelBinding,
  type DirectMediaModelBinding,
} from "../direct-media/index.js";
import {
  OpenAiImageAdapter,
  probeOpenAiImageModel,
  type OpenAiImageAdapterDependencies,
} from "./adapter.js";
import type { ProviderHttpTransport } from "../node/http-transport.js";
import {
  openAiImageConfigurationFor,
  OPENAI_IMAGE_MODEL_DESCRIPTOR_VERSION,
} from "./configuration.js";
import { openAiImageProductionCapabilityFor } from "./production-capability.js";
import { openAiImageParameterValidator } from "./schemas.js";

const ADAPTER = { id: "openai-image", version: "1.0.0" } as const;

export type OpenAiImageRegistration = ProviderAdapterRegistration;
export type OpenAiImageRegistrationDependencies = Omit<
  OpenAiImageAdapterDependencies,
  "concurrency" | "snapshot_id"
> & { readonly control: Pick<ProviderHttpTransport, "request"> };

export function createOpenAiImageBindings(
  profile: SafeProviderProfileV4,
): readonly DirectMediaModelBinding[] {
  try {
    const parsed = parseProfile(profile);
    return Object.freeze(parsed.models.map((model) => {
      const binding = createDirectMediaModelBinding({
        model,
        parameters: openAiImageParameterValidator,
        profile_id: parsed.profile_id,
        protocol: createDirectMediaProtocolBinding({
          adapter: ADAPTER,
          capability: "image",
          input_roles: ["reference_image"],
          model_id: model.model_id,
          model_version: model.version,
          operation: "openai-image",
          output_policy: "base64-only",
          protocol: "openai-image-v1-sync",
          provider_id: "openai-image",
          submission: "synchronous",
          supports_cancel: false,
          version: "1.0.0",
        }),
      });
      if (!validModel(parsed, model, binding)) throw invalidCatalog();
      return binding;
    }));
  } catch {
    throw invalidCatalog();
  }
}

export function createOpenAiImageRegistration(
  profile: SafeProviderProfileV4,
  bindings: readonly DirectMediaModelBinding[],
  dependencies: OpenAiImageRegistrationDependencies,
): OpenAiImageRegistration {
  assertDependencies(dependencies);
  const pinnedBindings = pinBindings(bindings);
  const bindingsByModel = new Map(pinnedBindings.map((entry) => [entry.protocol.model_id, entry]));
  if (bindingsByModel.size !== pinnedBindings.length) throw invalidRegistration();
  const pinnedProfile = pinProfile(profile, bindingsByModel);
  const profileJson = canonicalProviderJson(pinnedProfile);
  const imageConfigurations = Object.create(null) as Record<string, ImageGenerationConstraints>;
  const productionCapabilities = Object.create(null) as Record<string, ProductionCapabilityV1>;
  for (const { model_id } of pinnedProfile.models) {
    imageConfigurations[model_id] = openAiImageConfigurationFor(model_id);
    const capability = openAiImageProductionCapabilityFor(model_id);
    if (capability !== undefined) productionCapabilities[model_id] = capability;
  }
  const pinnedDependencies = Object.freeze({
    clock: dependencies.clock,
    control: dependencies.control,
    materializer: dependencies.materializer,
    media: dependencies.media,
    resources: dependencies.resources,
  });

  return Object.freeze({
    connection: Object.freeze({
      mode: "remote-safe" as const,
      async probe(signal: AbortSignal): Promise<void> {
        for (const { model_id } of pinnedProfile.models) {
          await probeOpenAiImageModel(pinnedProfile, model_id, {
            clock: pinnedDependencies.clock,
            control: pinnedDependencies.control,
          }, signal);
        }
      },
    }),
    createImage(model: ModelDescriptor, context: ProviderAdapterContext) {
      assertOperational(
        context.profile,
        model,
        pinnedProfile,
        profileJson,
      );
      const binding = bindingsByModel.get(model.model_id);
      if (binding === undefined) throw invalidRegistration();
      return new OpenAiImageAdapter(context.profile, model, binding, {
        clock: pinnedDependencies.clock,
        concurrency: context.concurrency,
        materializer: pinnedDependencies.materializer,
        media: pinnedDependencies.media,
        resources: pinnedDependencies.resources,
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
    image_configurations: Object.freeze(imageConfigurations),
    production_capabilities: Object.freeze(productionCapabilities),
    dispose() {},
    models: pinnedProfile.models,
    profile_id: pinnedProfile.profile_id,
  });
}

function assertDependencies(dependencies: OpenAiImageRegistrationDependencies): void {
  if (
    dependencies === null ||
    typeof dependencies !== "object" ||
    dependencies.clock === null ||
    typeof dependencies.clock !== "object" ||
    typeof dependencies.clock.now !== "function" ||
    dependencies.control === null ||
    typeof dependencies.control !== "object" ||
    dependencies.media === null ||
    typeof dependencies.media !== "object" ||
    dependencies.materializer === null ||
    typeof dependencies.materializer !== "object" ||
    dependencies.resources === null ||
    typeof dependencies.resources !== "object"
  ) throw invalidRegistration();
}

function pinBindings(
  bindings: readonly DirectMediaModelBinding[],
): readonly DirectMediaModelBinding[] {
  try {
    return Object.freeze(bindings.map((binding) => verifyDirectMediaModelBinding(binding)));
  } catch {
    throw invalidRegistration();
  }
}

function pinProfile(
  profile: SafeProviderProfileV4,
  bindings: ReadonlyMap<string, DirectMediaModelBinding>,
): SafeProviderProfileV4 {
  try {
    const parsed = parseProfile(profile);
    if (
      parsed.credential_ref === undefined ||
      parsed.models.length === 0 ||
      bindings.size !== parsed.models.length ||
      !parsed.models.every((model) => validModel(parsed, model, bindings.get(model.model_id)))
    ) throw invalidRegistration();
    return freezeValue(parsed) as SafeProviderProfileV4;
  } catch {
    throw invalidRegistration();
  }
}

function parseProfile(profile: SafeProviderProfileV4): SafeProviderProfileV4 {
  const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
  const modelIds = new Set(parsed.models.map(({ model_id }) => model_id));
  if (
    parsed.adapter.id !== ADAPTER.id ||
    parsed.adapter.version !== ADAPTER.version ||
    parsed.provider_id !== "openai-image" ||
    parsed.endpoint.kind !== "https" ||
    parsed.credential_kind !== "bearer" ||
    modelIds.size !== parsed.models.length
  ) throw invalidCatalog();
  return parsed;
}

function validModel(
  profile: SafeProviderProfileV4,
  model: ModelDescriptor,
  binding: DirectMediaModelBinding | undefined,
): boolean {
  return (
    model.adapter.id === ADAPTER.id &&
    model.adapter.version === ADAPTER.version &&
    model.provider_id === profile.provider_id &&
    model.version === OPENAI_IMAGE_MODEL_DESCRIPTOR_VERSION &&
    model.capabilities.length === 1 &&
    model.capabilities[0] === "image" &&
    model.input_modalities.length === 2 &&
    model.input_modalities[0] === "text" &&
    model.input_modalities[1] === "image" &&
    model.output_modalities.length === 1 &&
    model.output_modalities[0] === "image" &&
    model.verified &&
    canonicalProviderJson(model.parameter_schema) ===
      canonicalProviderJson(openAiImageParameterValidator.parameter_schema) &&
    binding !== undefined &&
    directMediaModelBindingMatchesModel(binding, profile.profile_id, model) &&
    binding.protocol.capability === "image" &&
    binding.protocol.operation === "openai-image" &&
    binding.protocol.protocol === "openai-image-v1-sync" &&
    binding.protocol.version === "1.0.0" &&
    binding.protocol.output_policy === "base64-only" &&
    binding.protocol.submission === "synchronous" &&
    !binding.protocol.supports_cancel &&
    binding.protocol.input_roles.length === 1 &&
    binding.protocol.input_roles[0] === "reference_image"
  );
}

function assertOperational(
  profile: SafeProviderProfileV4,
  model: ModelDescriptor,
  pinnedProfile: SafeProviderProfileV4,
  profileJson: string,
): void {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    if (
      canonicalProviderJson(parsed) !== profileJson ||
      !pinnedProfile.models.some((entry) =>
        canonicalProviderJson(entry) === canonicalProviderJson(model)
      )
    ) throw invalidRegistration();
  } catch {
    throw invalidRegistration();
  }
}

function invalidRegistration(): TypeError {
  return new TypeError("OpenAI Image registration configuration is invalid");
}

function invalidCatalog(): TypeError {
  return new TypeError("OpenAI Image binding catalog is invalid");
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

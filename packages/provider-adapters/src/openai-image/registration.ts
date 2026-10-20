import {openAiImageProductionCapability} from "./production-capability.js";
import {openAiImageConfiguration} from "./configuration.js";
import {
  safeProviderProfileV4Schema,
  type ModelDescriptor,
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
import { openAiImageParameterValidator } from "./schemas.js";

const ADAPTER = { id: "openai-image", version: "1.0.0" } as const;
const MODEL_ID = "gpt-image-2";
const MODEL_VERSION = "2026-04-21";

export type OpenAiImageRegistration = ProviderAdapterRegistration;
export type OpenAiImageRegistrationDependencies = Omit<
  OpenAiImageAdapterDependencies,
  "concurrency" | "snapshot_id"
> & { readonly control: Pick<ProviderHttpTransport, "request"> };

export function createOpenAiImageBindings(
  profile: SafeProviderProfileV4,
): readonly DirectMediaModelBinding[] {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    if (
      parsed.adapter.id !== ADAPTER.id ||
      parsed.adapter.version !== ADAPTER.version ||
      parsed.provider_id !== "openai-image" ||
      parsed.endpoint.kind !== "https" ||
      parsed.credential_kind !== "bearer" ||
      parsed.models.length !== 1
    ) throw invalidCatalog();
    const model = parsed.models[0]!;
    const binding = createDirectMediaModelBinding({
      model,
      parameters: openAiImageParameterValidator,
      profile_id: parsed.profile_id,
      protocol: createDirectMediaProtocolBinding({
        adapter: ADAPTER,
        capability: "image",
        input_roles: ["reference_image"],
        model_id: MODEL_ID,
        model_version: MODEL_VERSION,
        operation: "openai-image",
        output_policy: "base64-only",
        protocol: "openai-image-v1-sync",
        provider_id: "openai-image",
        submission: "synchronous",
        supports_cancel: false,
        version: "1.0.0",
      }),
    });
    if (!validModel(parsed, model, [binding])) throw invalidCatalog();
    return Object.freeze([binding]);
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
  const pinnedProfile = pinProfile(profile, pinnedBindings);
  const profileJson = canonicalProviderJson(pinnedProfile);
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
      probe(signal: AbortSignal): Promise<void> {
        return probeOpenAiImageModel(pinnedProfile, {
          clock: pinnedDependencies.clock,
          control: pinnedDependencies.control,
        }, signal);
      },
    }),
    createImage(model: ModelDescriptor, context: ProviderAdapterContext) {
      assertOperational(
        context.profile,
        model,
        pinnedProfile,
        pinnedBindings,
        profileJson,
      );
      const binding = pinnedBindings.find((entry) =>
        entry.protocol.model_id === model.model_id
      );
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
    image_configurations:{[MODEL_ID]:openAiImageConfiguration},
    production_capabilities:{[MODEL_ID]:openAiImageProductionCapability},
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
  bindings: readonly DirectMediaModelBinding[],
): SafeProviderProfileV4 {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    if (
      parsed.adapter.id !== ADAPTER.id ||
      parsed.adapter.version !== ADAPTER.version ||
      parsed.provider_id !== "openai-image" ||
      parsed.endpoint.kind !== "https" ||
      parsed.credential_kind !== "bearer" ||
      parsed.credential_ref === undefined ||
      parsed.models.length !== 1 ||
      bindings.length !== 1 ||
      !validModel(parsed, parsed.models[0]!, bindings)
    ) throw invalidRegistration();
    return freezeValue(parsed) as SafeProviderProfileV4;
  } catch {
    throw invalidRegistration();
  }
}

function validModel(
  profile: SafeProviderProfileV4,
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
  bindings: readonly DirectMediaModelBinding[],
  profileJson: string,
): void {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    if (
      canonicalProviderJson(parsed) !== profileJson ||
      !pinnedProfile.models.some((entry) =>
        canonicalProviderJson(entry) === canonicalProviderJson(model)
      ) ||
      !validModel(parsed, model, bindings)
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

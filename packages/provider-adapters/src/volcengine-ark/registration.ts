import {
  imageGenerationConstraintsSchema,
  productionCapabilitySchema,
  safeProviderProfileV4Schema,
  type ModelDescriptor,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";

import { seedanceVideoReferenceRoute } from "../ark-agent-plan/production-capability.js";
import { canonicalProviderJson } from "../core/canonical-json.js";
import type { ProviderAdapterContext, ProviderAdapterRegistration } from "../core/registry.js";
import {
  createDirectMediaModelBinding,
  createDirectMediaProtocolBinding,
  directMediaModelBindingKey,
  directMediaModelBindingMatchesModel,
  verifyDirectMediaModelBinding,
  type DirectMediaModelBinding,
} from "../direct-media/index.js";
import {
  SeedreamImageAdapter,
  type SeedreamImageAdapterDependencies,
} from "./image-adapter.js";
import {
  SeedanceVideoAdapter,
  type SeedanceVideoAdapterDependencies,
} from "./video-adapter.js";
import { seedanceVideoParameterValidator, seedreamImageParameterValidator, seedreamImageSizes } from "./schemas.js";

const ADAPTER = { id: "volcengine-ark-media", version: "1.0.0" } as const;
const MODEL_ID = "doubao-seedream-5-0-260128";
const MODEL_VERSION = "260128";
const VIDEO_MODEL_ID = "doubao-seedance-2-0-260128";
const VIDEO_PROTOCOL = "ark-video-v3-async";

export type VolcengineArkRegistration = ProviderAdapterRegistration;
export type VolcengineArkRegistrationDependencies = Omit<
  SeedreamImageAdapterDependencies,
  "concurrency" | "snapshot_id"
> & {
  readonly video?: Omit<
    SeedanceVideoAdapterDependencies,
    "clock" | "concurrency" | "materializer" | "media" | "resources"
  >;
};

export function createVolcengineArkBindings(
  profile: SafeProviderProfileV4,
): readonly DirectMediaModelBinding[] {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    if (
      parsed.adapter.id !== ADAPTER.id ||
      parsed.adapter.version !== ADAPTER.version ||
      parsed.provider_id !== "volcengine-ark" ||
      parsed.endpoint.kind !== "https" ||
      parsed.credential_kind !== "bearer"
    ) throw invalidCatalog();

    const expectedModels = volcengineArkModels();
    const selected = new Map<string, ModelDescriptor>();
    for (const model of parsed.models) {
      const expected = expectedModels.find((entry) => entry.model_id === model.model_id);
      if (
        expected === undefined ||
        selected.has(model.model_id) ||
        canonicalProviderJson(model) !== canonicalProviderJson(model.model_id === VIDEO_MODEL_ID && !model.input_modalities.includes("video") ? { ...expected, input_modalities: ["text", "image"] } : expected)
      ) throw invalidCatalog();
      selected.set(model.model_id, model);
    }

    const bindings = expectedModels
      .flatMap(model => selected.get(model.model_id) ?? [])
      .map((model) => model.model_id === MODEL_ID
        ? createDirectMediaModelBinding({
          model,
          parameters: seedreamImageParameterValidator,
          profile_id: parsed.profile_id,
          protocol: createDirectMediaProtocolBinding({
            adapter: ADAPTER,
            capability: "image",
            input_roles: ["reference_image"],
            model_id: MODEL_ID,
            model_version: MODEL_VERSION,
            operation: "ark-image",
            output_policy: "base64-only",
            protocol: "ark-image-v3-sync",
            provider_id: "volcengine-ark",
            submission: "synchronous",
            supports_cancel: false,
            version: "1.0.0",
          }),
        })
        : createDirectMediaModelBinding({
          model,
          parameters: seedanceVideoParameterValidator,
          ...(model.input_modalities.includes("video") && { directVideo: {
            max_reference_videos: 3, max_reference_images: 0, max_reference_audio: 0, frames_and_references: "separate",
            last_frame_requires_first: true, audio_reference_requires_image: false, native_audio: true, default_generate_audio: false,
            output_sizes: [{ width: 1280, height: 720 }, { width: 720, height: 1280 }], min_duration_seconds: 4, max_duration_seconds: 15,
          } }),
          profile_id: parsed.profile_id,
          protocol: createDirectMediaProtocolBinding({
            adapter: ADAPTER,
            capability: "video",
            input_roles: model.input_modalities.includes("video") ? ["first_frame", "reference_video"] : ["first_frame"],
            model_id: VIDEO_MODEL_ID,
            model_version: MODEL_VERSION,
            operation: "ark-video",
            output_policy: "ark-managed",
            protocol: VIDEO_PROTOCOL,
            provider_id: "volcengine-ark",
            submission: "async-task",
            supports_cancel: true,
            version: "1.0.0",
          }),
        }));
    return Object.freeze(bindings);
  } catch {
    throw invalidCatalog();
  }
}

export function createVolcengineArkRegistration(
  profile: SafeProviderProfileV4,
  bindings: readonly DirectMediaModelBinding[],
  dependencies: VolcengineArkRegistrationDependencies,
): VolcengineArkRegistration {
  assertDependencies(dependencies);
  const pinnedBindings = pinBindings(bindings);
  const pinnedProfile = pinProfile(profile, pinnedBindings);
  const capabilities = capabilitiesFor(pinnedProfile);
  if (capabilities.includes("video") && dependencies.video === undefined) throw invalidRegistration();
  const profileJson = canonicalProviderJson(pinnedProfile);
  const pinnedDependencies = Object.freeze({ ...dependencies });
  const video = pinnedBindings.find(binding => binding.protocol.model_id === VIDEO_MODEL_ID && binding.protocol.input_roles.includes("reference_video"));

  return Object.freeze({
    connection: Object.freeze({ mode: "local-validation" as const }),
    ...(capabilities.includes("image") ? { createImage(model: ModelDescriptor, context: ProviderAdapterContext) {
      assertOperational(context.profile, model, pinnedProfile, pinnedBindings, profileJson);
      const binding = bindingFor(pinnedBindings, model, "image");
      if (binding === undefined) throw invalidRegistration();
      return new SeedreamImageAdapter(context.profile, model, binding, {
        ...pinnedDependencies,
        concurrency: context.concurrency,
        snapshot_id: context.snapshot_id,
      });
    } } : {}),
    ...(capabilities.includes("video") ? { createVideo(model: ModelDescriptor, context: ProviderAdapterContext) {
      assertOperational(context.profile, model, pinnedProfile, pinnedBindings, profileJson);
      const binding = bindingFor(pinnedBindings, model, "video");
      if (binding === undefined || pinnedDependencies.video === undefined) throw invalidRegistration();
      if (context.snapshot_id !== pinnedDependencies.video.snapshot.snapshot_id) throw invalidRegistration();
      return new SeedanceVideoAdapter(context.profile, model, binding, {
        ...pinnedDependencies.video,
        clock: pinnedDependencies.clock,
        concurrency: context.concurrency,
        materializer: pinnedDependencies.materializer,
        media: pinnedDependencies.media,
        resources: pinnedDependencies.resources,
      });
    } } : {}),
    descriptor: Object.freeze({
      adapter: ADAPTER,
      capabilities,
      config_schema_version: 1 as const,
      display_name: pinnedProfile.display_name,
      provider_id: pinnedProfile.provider_id,
      transport_kinds: Object.freeze(["https"] as const),
    }),
    directMediaBindings: pinnedBindings,
    ...(video && { production_capabilities: Object.freeze({ [VIDEO_MODEL_ID]: productionCapabilitySchema.parse({
      schema_version: 1, mapping_version: "production-routes-1", adapter: ADAPTER,
      model_id: VIDEO_MODEL_ID, model_version: MODEL_VERSION, capability: "video",
      routes: [seedanceVideoReferenceRoute(3, Array.from({ length: 12 }, (_, index) => index + 4))],
    }) }) }),
    ...(capabilities.includes("image") ? {
      image_configurations: Object.freeze({
        [MODEL_ID]: imageGenerationConstraintsSchema.parse({
          schema_version: 1,
          id: `seedream-image.${MODEL_ID}`,
          version: MODEL_VERSION,
          include_in_unchanged_request: false,
          dimensions: { kind: "sizes", sizes: seedreamImageSizes },
        }),
      }),
    } : {}),
    dispose() {},
    models: pinnedProfile.models,
    profile_id: pinnedProfile.profile_id,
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
  const video = dependencies.video;
  if (video !== undefined && (
    video === null || typeof video !== "object" ||
    typeof video.observe_failure !== "function" ||
    !Number.isSafeInteger(video.poll_interval_ms) || video.poll_interval_ms <= 0 ||
    video.snapshot === null || typeof video.snapshot !== "object" ||
    video.sleeper === null || typeof video.sleeper !== "object" || typeof video.sleeper.sleep !== "function" ||
    video.store === null || typeof video.store !== "object" ||
    typeof video.store.bind !== "function" || typeof video.store.require !== "function" ||
    typeof video.store.transition !== "function" || typeof video.store.complete !== "function"
  )) throw invalidRegistration();
}

function pinBindings(bindings: readonly DirectMediaModelBinding[]): readonly DirectMediaModelBinding[] {
  try {
    if (bindings.length === 0) throw invalidRegistration();
    const pinned = bindings.map((binding) => verifyDirectMediaModelBinding(binding));
    if (new Set(pinned.map(directMediaModelBindingKey)).size !== pinned.length) throw invalidRegistration();
    return Object.freeze(pinned);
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
      parsed.provider_id !== "volcengine-ark" ||
      parsed.endpoint.kind !== "https" ||
      parsed.credential_kind !== "bearer" ||
      parsed.credential_ref === undefined ||
      parsed.models.length === 0 ||
      parsed.models.some((model) => !validModel(parsed, model, bindings)) ||
      bindings.length !== parsed.models.length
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
  const capability = model.capabilities.length === 1 ? model.capabilities[0] : undefined;
  const binding = capability === "image" || capability === "video"
    ? bindingFor(bindings, model, capability)
    : undefined;
  if (binding === undefined) return false;
  if (capability === "video") {
    return (
      model.adapter.id === ADAPTER.id &&
      model.adapter.version === ADAPTER.version &&
      model.provider_id === profile.provider_id &&
      model.model_id === VIDEO_MODEL_ID &&
      model.version === MODEL_VERSION &&
      canonicalProviderJson(model.input_modalities) === canonicalProviderJson(model.input_modalities.includes("video") ? ["text", "image", "video"] : ["text", "image"]) &&
      canonicalProviderJson(model.output_modalities) === canonicalProviderJson(["video"]) &&
      model.verified &&
      canonicalProviderJson(model.parameter_schema) === canonicalProviderJson(seedanceVideoParameterValidator.parameter_schema) &&
      directMediaModelBindingMatchesModel(binding, profile.profile_id, model) &&
      binding.protocol.operation === "ark-video" &&
      binding.protocol.output_policy === "ark-managed" &&
      binding.protocol.protocol === VIDEO_PROTOCOL &&
      binding.protocol.version === "1.0.0" &&
      binding.protocol.submission === "async-task" &&
      binding.protocol.supports_cancel &&
      canonicalProviderJson(binding.protocol.input_roles) === canonicalProviderJson(model.input_modalities.includes("video") ? ["first_frame", "reference_video"] : ["first_frame"])
    );
  }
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
    directMediaModelBindingMatchesModel(binding, profile.profile_id, model) &&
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

function bindingFor(
  bindings: readonly DirectMediaModelBinding[],
  model: ModelDescriptor,
  capability: "image" | "video",
): DirectMediaModelBinding | undefined {
  return bindings.find((entry) =>
    entry.protocol.model_id === model.model_id &&
    entry.protocol.model_version === model.version &&
    entry.protocol.capability === capability
  );
}

function capabilitiesFor(profile: SafeProviderProfileV4): readonly ("image" | "video")[] {
  const capabilities: Array<"image" | "video"> = [];
  if (profile.models.some((model) => model.capabilities.includes("image"))) capabilities.push("image");
  if (profile.models.some((model) => model.capabilities.includes("video"))) capabilities.push("video");
  return Object.freeze(capabilities);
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

function invalidCatalog(): TypeError {
  return new TypeError("Volcengine Ark binding catalog is invalid");
}

function volcengineArkModels(): readonly ModelDescriptor[] {
  return Object.freeze([
    Object.freeze({
      adapter: ADAPTER,
      capabilities: Object.freeze(["image"] as const),
      input_modalities: Object.freeze(["text", "image"] as const),
      model_id: MODEL_ID,
      output_modalities: Object.freeze(["image"] as const),
      parameter_schema: seedreamImageParameterValidator.parameter_schema,
      provider_id: "volcengine-ark",
      verified: true,
      version: MODEL_VERSION,
    }),
    Object.freeze({
      adapter: ADAPTER,
      capabilities: Object.freeze(["video"] as const),
      input_modalities: Object.freeze(["text", "image", "video"] as const),
      model_id: VIDEO_MODEL_ID,
      output_modalities: Object.freeze(["video"] as const),
      parameter_schema: seedanceVideoParameterValidator.parameter_schema,
      provider_id: "volcengine-ark",
      verified: true,
      version: MODEL_VERSION,
    }),
  ]);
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

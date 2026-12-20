import { partnerResultOrigins } from "./partner-video.js";
import { dashScopeDirectVideo, dashScopeProductionCapability } from "./production-capability.js";
import { happyWanPrimeVideoParameters } from "./happywan.js";
import { isProviderModelAvailableForScope, safeProviderProfileV4Schema, type ImageGenerationConstraints, type ModelDescriptor, type SafeProviderProfileV4 } from "@onepix/model-ports";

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
import { dashScopeVideoProtocol, listDashScopeModelDescriptors } from "./catalog.js";
import { DashScopeAsrAdapter } from "./asr-adapter.js";
import { ProviderSpeechAdapter } from "../speech/provider-speech-adapter.js";
import { DirectTtsAdapter, type DirectTtsAdapterDependencies } from "../tts/adapter.js";
import { directTtsProtocolBindingForProfile } from "../tts/catalog.js";
import { retainedSpeechConfiguration } from "../tts/speech-configuration.js";
import { DashScopeImageAdapter, type DashScopeImageAdapterDependencies } from "./image-adapter.js";
import {
  dashScopeImageModelVersion,
  dashScopeImageParameterValidator,
  dashScopeQwenImage,
  dashScopeQwenImageDimensions,
  dashScopeVideoParameterValidator,
  dashScopeVisionInputRoles,
  dashScopeVisionModelVersion,
  dashScopeVisionParameterValidator,
  dashScopeWan26ImageDimensions,
  dashScopeWan27ImageDimensions,
} from "./schemas.js";
import { DashScopeVideoAdapter, type DashScopeVideoAdapterDependencies } from "./video-adapter.js";
import { DashScopeVisionAdapter, type DashScopeVisionAdapterDependencies } from "./vision-adapter.js";

const ADAPTER = { id: "dashscope-media", version: "1.0.0" } as const;

export type DashScopeRegistration = ProviderAdapterRegistration;
export type DashScopeRegistrationDependencies = Omit<DashScopeVisionAdapterDependencies, "concurrency" | "snapshot_id"> & {
  readonly speech?: Pick<DirectTtsAdapterDependencies, "finalizer" | "http" | "retriever">;
  readonly image?: Omit<
    DashScopeImageAdapterDependencies,
    "clock" | "concurrency" | "control" | "media"
  >;
  readonly partnerMaterializer?: (origins: readonly string[]) => DashScopeVideoAdapterDependencies["materializer"];
  readonly video?: Omit<
    DashScopeVideoAdapterDependencies,
    "clock" | "concurrency" | "control" | "media"
  >;
};

export function createDashScopeBindings(
  profile: SafeProviderProfileV4,
): readonly DirectMediaModelBinding[] {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    if (
      parsed.adapter.id !== ADAPTER.id ||
      parsed.adapter.version !== ADAPTER.version ||
      parsed.provider_id !== "dashscope" ||
      parsed.endpoint.kind !== "https" ||
      parsed.credential_kind !== "bearer"
    ) throw invalidCatalog();

    const expectedModels = listDashScopeModelDescriptors();
    const selected = new Map<string, ModelDescriptor>();
    for (const model of parsed.models) {
      const expected = expectedModels.find((entry) => entry.model_id === model.model_id);
      const pinnedVideo = expected?.capabilities.includes("video")
        ? dashScopeVideoParameterValidator(model.model_id, model.parameter_schema) : undefined;
      if (
        expected === undefined ||
        selected.has(model.model_id) ||
        canonicalProviderJson(model) !== canonicalProviderJson(pinnedVideo
          ? { ...expected, parameter_schema: pinnedVideo.parameter_schema } : expected)
      ) throw invalidCatalog();
      selected.set(model.model_id, model);
    }

    return Object.freeze(expectedModels
      .filter((model) => selected.has(model.model_id) && !isAudioModel(model))
      .map((model) => createDashScopeBinding(parsed.profile_id, selected.get(model.model_id)!)));
  } catch {
    throw invalidCatalog();
  }
}

export function createDashScopeRegistration(profile: SafeProviderProfileV4, bindings: readonly DirectMediaModelBinding[], dependencies: DashScopeRegistrationDependencies): DashScopeRegistration {
  const pinnedBindings = pinBindings(bindings);
  const pinned = pinProfile(profile, pinnedBindings);
  const capabilities = capabilitiesFor(pinned);
  if (capabilities.includes("image") && dependencies.image === undefined) throw invalidRegistration();
  if (capabilities.includes("video") && dependencies.video === undefined) throw invalidRegistration();
  const profileJson = canonicalProviderJson(pinned);
  // Recovery-only hosts do not install a synthesizer. Keep their image/video
  // bindings usable even when the saved profile also contains audio models.
  const speech = dependencies.speech;
  const speechConfigurations = Object.fromEntries(pinned.models
    .filter(model => speech && model.capabilities.includes("speech") &&
      isProviderModelAvailableForScope(pinned, model.model_id, "direct"))
    .map(model => [model.model_id, retainedSpeechConfiguration(pinned, model, directTtsProtocolBindingForProfile(pinned))]));
  const imageConfigurations = Object.fromEntries(pinned.models.flatMap(({ model_id, version }) => {
    const dimensions = model_id === "wan2.6-t2i" ? dashScopeWan26ImageDimensions
      : model_id === "wan2.7-image" ? dashScopeWan27ImageDimensions
      : dashScopeQwenImage(model_id) ? dashScopeQwenImageDimensions : undefined;
    return dimensions ? [[model_id, Object.freeze({
      schema_version: 1,
      id: `dashscope-image.${model_id}`,
      version,
      include_in_unchanged_request: false,
      dimensions,
    } satisfies ImageGenerationConstraints)]] : [];
  }));
  return Object.freeze({
    connection: Object.freeze({ mode: "local-validation" as const }),
    speech_configurations: Object.freeze(speechConfigurations),
    ...(capabilities.includes("speech") ? { createSpeech(model: ModelDescriptor, context: ProviderAdapterContext) {
      if (!speech) throw invalidRegistration();
      assertOperational(context.profile, model, pinned, pinnedBindings, profileJson, "speech");
      const inner = new DirectTtsAdapter(pinned, model, directTtsProtocolBindingForProfile(pinned), {
        ...speech, clock: dependencies.clock, concurrency: context.concurrency, snapshot_id: context.snapshot_id,
      });
      return new ProviderSpeechAdapter({ adapter: pinned.adapter, inner, model_id: model.model_id, provider_id: pinned.provider_id });
    } } : {}),
    ...(capabilities.includes("transcription") ? { createTranscription(model: ModelDescriptor, context: ProviderAdapterContext) {
      assertOperational(context.profile, model, pinned, pinnedBindings, profileJson, "transcription");
      return new DashScopeAsrAdapter(pinned, model, {
        clock: dependencies.clock, concurrency: context.concurrency, http: dependencies.http,
        resources: dependencies.resources, snapshot_id: context.snapshot_id,
      });
    } } : {}),
    ...(capabilities.includes("image") ? { createImage(model: ModelDescriptor, context: ProviderAdapterContext) {
      assertOperational(context.profile, model, pinned, pinnedBindings, profileJson, "image");
      const binding = bindingFor(pinnedBindings, model, "image");
      if (binding === undefined || dependencies.image === undefined) throw invalidRegistration();
      if (context.snapshot_id !== dependencies.image.snapshot.snapshot_id) throw invalidRegistration();
      return new DashScopeImageAdapter(context.profile, model, binding, {
        ...dependencies.image,
        clock: dependencies.clock,
        concurrency: context.concurrency,
        control: context.http,
        media: dependencies.http,
      });
    } } : {}),
    ...(capabilities.includes("video") ? { createVideo(model: ModelDescriptor, context: ProviderAdapterContext) {
      assertOperational(context.profile, model, pinned, pinnedBindings, profileJson, "video");
      const binding = bindingFor(pinnedBindings, model, "video");
      if (binding === undefined || dependencies.video === undefined) throw invalidRegistration();
      if (context.snapshot_id !== dependencies.video.snapshot.snapshot_id) throw invalidRegistration();
      const origins = partnerResultOrigins(model.model_id);
      return new DashScopeVideoAdapter(context.profile, model, binding, {
        ...dependencies.video,
        ...(origins.length && dependencies.partnerMaterializer && {materializer: dependencies.partnerMaterializer(origins)}),
        clock: dependencies.clock,
        concurrency: context.concurrency,
        control: context.http,
        media: dependencies.http,
      });
    } } : {}),
    ...(capabilities.includes("vision") ? { createVision(model: ModelDescriptor, context: ProviderAdapterContext) {
      assertOperational(context.profile, model, pinned, pinnedBindings, profileJson, "vision");
      const binding = bindingFor(pinnedBindings, model, "vision");
      if (binding === undefined) throw invalidRegistration();
      return new DashScopeVisionAdapter(context.profile, model, binding, { ...dependencies, concurrency: context.concurrency, snapshot_id: context.snapshot_id });
    } } : {}),
    descriptor: Object.freeze({ adapter: ADAPTER, capabilities, config_schema_version: 1 as const, display_name: pinned.display_name, provider_id: pinned.provider_id, transport_kinds: Object.freeze(["https"] as const) }),
    directMediaBindings: pinnedBindings,
    image_configurations: Object.freeze(imageConfigurations),
    production_capabilities:Object.fromEntries(pinned.models.flatMap(model=>{const descriptor=dashScopeProductionCapability(model.model_id,model.version);return descriptor?[[model.model_id,descriptor]]:[];})),
    dispose() {},
    models: pinned.models,
    profile_id: pinned.profile_id,
  });
}

function pinBindings(bindings: readonly DirectMediaModelBinding[]): readonly DirectMediaModelBinding[] {
  try {
    const pinned = bindings.map((binding) => verifyDirectMediaModelBinding(binding));
    const keys = pinned.map(directMediaModelBindingKey);
    if (new Set(keys).size !== keys.length) throw invalidRegistration();
    return Object.freeze(pinned);
  } catch { throw invalidRegistration(); }
}

function pinProfile(profile: SafeProviderProfileV4, bindings: readonly DirectMediaModelBinding[]): SafeProviderProfileV4 {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    if (parsed.adapter.id !== ADAPTER.id || parsed.adapter.version !== ADAPTER.version || parsed.provider_id !== "dashscope" || parsed.endpoint.kind !== "https" || parsed.credential_kind !== "bearer" || parsed.credential_ref === undefined || parsed.models.length === 0 || parsed.models.some((model) => !validModel(parsed, model, bindings))) throw invalidRegistration();
    if (bindings.length !== parsed.models.filter(model => !isAudioModel(model)).length) throw invalidRegistration();
    return freezeValue(parsed) as SafeProviderProfileV4;
  } catch { throw invalidRegistration(); }
}

function isAudioModel(model: ModelDescriptor): boolean {
  return model.capabilities.includes("speech") || model.capabilities.includes("transcription");
}

function validModel(profile: SafeProviderProfileV4, model: ModelDescriptor, bindings: readonly DirectMediaModelBinding[]): boolean {
  if (isAudioModel(model)) {
    const preset = listDashScopeModelDescriptors().find(entry => entry.model_id === model.model_id);
    return preset !== undefined && canonicalProviderJson(model) === canonicalProviderJson(preset);
  }
  const capability = model.capabilities.length === 1 ? model.capabilities[0] : undefined;
  const binding = capability === "vision" || capability === "image" || capability === "video"
    ? bindingFor(bindings, model, capability)
    : undefined;
  if (
    model.adapter.id !== ADAPTER.id ||
    model.adapter.version !== ADAPTER.version ||
    model.provider_id !== profile.provider_id ||
    !model.verified ||
    binding === undefined ||
    !directMediaModelBindingMatchesModel(binding, profile.profile_id, model)
  ) return false;
  if (capability === "vision") {
    return model.version === dashScopeVisionModelVersion(model.model_id) &&
      canonicalProviderJson(binding.protocol.input_roles) === canonicalProviderJson(dashScopeVisionInputRoles(model.model_id)) &&
      binding.protocol.operation === "dashscope-vision" && binding.protocol.protocol === "dashscope-vl-sync" &&
      binding.protocol.output_policy === "none" && binding.protocol.submission === "synchronous" && !binding.protocol.supports_cancel;
  }
  if (capability === "video") {
    const expected = dashScopeVideoProtocol(model.model_id);
    const expectedParameters = dashScopeVideoParameterValidator(model.model_id, model.parameter_schema);
    if (expected === undefined || model.version !== expected.version || binding.protocol.operation !== "dashscope-video" || binding.protocol.output_policy !== "dashscope-managed" || binding.protocol.protocol !== expected.protocol || binding.protocol.submission !== "async-task" || !binding.protocol.supports_cancel || canonicalProviderJson(binding.protocol.input_roles) !== canonicalProviderJson(expected.inputRoles)) return false;
    const directVideo = dashScopeDirectVideo(expected.protocol, expectedParameters === happyWanPrimeVideoParameters, model.model_id);
    return expectedParameters !== undefined &&
      canonicalProviderJson(binding.directVideo ?? null) === canonicalProviderJson(directVideo ?? null) &&
      canonicalProviderJson(model.parameter_schema) === canonicalProviderJson(expectedParameters.parameter_schema) &&
      canonicalProviderJson(binding.parameters.parameter_schema) === canonicalProviderJson(expectedParameters.parameter_schema);
  }
  if (capability !== "image" || model.version !== dashScopeImageModelVersion(model.model_id) || binding.protocol.operation !== "dashscope-image" || binding.protocol.output_policy !== "dashscope-managed") return false;
  const expected = imageProtocol(model.model_id);
  if (expected === undefined || binding.protocol.protocol !== expected.protocol || binding.protocol.submission !== expected.submission || binding.protocol.supports_cancel !== expected.supportsCancel || canonicalProviderJson(binding.protocol.input_roles) !== canonicalProviderJson(expected.inputRoles)) return false;
  const parameters = dashScopeImageParameterValidator(model.model_id);
  return parameters !== undefined &&
    canonicalProviderJson(model.parameter_schema) === canonicalProviderJson(parameters.parameter_schema) &&
    canonicalProviderJson(binding.parameters.parameter_schema) === canonicalProviderJson(parameters.parameter_schema);
}

function assertOperational(profile: SafeProviderProfileV4, model: ModelDescriptor, pinned: SafeProviderProfileV4, bindings: readonly DirectMediaModelBinding[], profileJson: string, capability: DashScopeCapability): void {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    if (!isProviderModelAvailableForScope(pinned, model.model_id, "direct")) throw invalidRegistration();
    if (model.capabilities.length !== 1 || model.capabilities[0] !== capability || canonicalProviderJson(parsed) !== profileJson || !pinned.models.some((entry) => canonicalProviderJson(entry) === canonicalProviderJson(model)) || !validModel(parsed, model, bindings)) throw invalidRegistration();
  } catch { throw invalidRegistration(); }
}

function bindingFor(bindings: readonly DirectMediaModelBinding[], model: ModelDescriptor, capability: "image" | "video" | "vision"): DirectMediaModelBinding | undefined {
  return bindings.find((entry) => entry.protocol.model_id === model.model_id && entry.protocol.model_version === model.version && entry.protocol.capability === capability);
}

function imageProtocol(modelId: string): { readonly inputRoles: readonly "reference_image"[]; readonly protocol: string; readonly submission: "async-task" | "synchronous"; readonly supportsCancel: boolean } | undefined {
  if (dashScopeQwenImage(modelId)) return {
    inputRoles: ["reference_image"], protocol: "dashscope-qwen-image-async", submission: "async-task", supportsCancel: true,
  };
  switch (modelId) {
    case "wan2.6-t2i": return { inputRoles: [], protocol: "dashscope-image-2.6-sync", submission: "synchronous", supportsCancel: false };
    case "wan2.7-image": return { inputRoles: ["reference_image"], protocol: "dashscope-image-2.7-sync", submission: "synchronous", supportsCancel: false };
    case "wan2.7-image-pro": return { inputRoles: ["reference_image"], protocol: "dashscope-image-2.7-async", submission: "async-task", supportsCancel: true };
    default: return undefined;
  }
}

const dashScopeCapabilities = ["vision", "image", "video", "speech", "transcription"] as const;
type DashScopeCapability = typeof dashScopeCapabilities[number];

function capabilitiesFor(profile: SafeProviderProfileV4): readonly DashScopeCapability[] {
  return Object.freeze(dashScopeCapabilities.filter(capability =>
    profile.models.some(model => model.capabilities.includes(capability))));
}

function invalidRegistration(): TypeError { return new TypeError("DashScope registration configuration is invalid"); }
function invalidCatalog(): TypeError { return new TypeError("DashScope binding catalog is invalid"); }

function createDashScopeBinding(
  profileId: SafeProviderProfileV4["profile_id"],
  model: ModelDescriptor,
): DirectMediaModelBinding {
  const capability = model.capabilities[0];
  if (capability === "vision") {
    const parameters = dashScopeVisionParameterValidator(model.model_id);
    if (parameters === undefined) throw invalidCatalog();
    return createDirectMediaModelBinding({
      model,
      parameters,
      profile_id: profileId,
      protocol: createDirectMediaProtocolBinding({
        adapter: ADAPTER,
        capability: "vision",
        input_roles: dashScopeVisionInputRoles(model.model_id),
        model_id: model.model_id,
        model_version: model.version,
        operation: "dashscope-vision",
        output_policy: "none",
        protocol: "dashscope-vl-sync",
        provider_id: "dashscope",
        submission: "synchronous",
        supports_cancel: false,
        version: "1.0.0",
      }),
    });
  }
  if (capability === "image") {
    const parameters = dashScopeImageParameterValidator(model.model_id);
    const expected = imageProtocol(model.model_id);
    if (parameters === undefined || expected === undefined) throw invalidCatalog();
    return createDirectMediaModelBinding({
      model,
      parameters,
      profile_id: profileId,
      protocol: createDirectMediaProtocolBinding({
        adapter: ADAPTER,
        capability: "image",
        input_roles: expected.inputRoles,
        model_id: model.model_id,
        model_version: model.version,
        operation: "dashscope-image",
        output_policy: "dashscope-managed",
        protocol: expected.protocol,
        provider_id: "dashscope",
        submission: expected.submission,
        supports_cancel: expected.supportsCancel,
        version: "1.0.0",
      }),
    });
  }
  if (capability === "video") {
    const parameters = dashScopeVideoParameterValidator(model.model_id, model.parameter_schema);
    const expected = dashScopeVideoProtocol(model.model_id);
    if (parameters === undefined || expected === undefined) throw invalidCatalog();
    const directVideo = dashScopeDirectVideo(expected.protocol, parameters === happyWanPrimeVideoParameters, model.model_id);
    return createDirectMediaModelBinding({
      model,
      parameters,
      ...(directVideo && { directVideo }),
      profile_id: profileId,
      protocol: createDirectMediaProtocolBinding({
        adapter: ADAPTER,
        capability: "video",
        input_roles: expected.inputRoles,
        model_id: model.model_id,
        model_version: model.version,
        operation: "dashscope-video",
        output_policy: "dashscope-managed",
        protocol: expected.protocol,
        provider_id: "dashscope",
        submission: "async-task",
        supports_cancel: true,
        version: "1.0.0",
      }),
    });
  }
  throw invalidCatalog();
}

function freezeValue(value: unknown): unknown { if (Array.isArray(value)) return Object.freeze(value.map(freezeValue)); if (value !== null && typeof value === "object") return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, freezeValue(nested)]))); return value; }

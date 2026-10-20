import {dashScopeProductionCapability} from "./production-capability.js";
import { safeProviderProfileV4Schema, type ModelDescriptor, type SafeProviderProfileV4 } from "@onepix/model-ports";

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
import { DashScopeImageAdapter, type DashScopeImageAdapterDependencies } from "./image-adapter.js";
import {
  dashScopeImageParameterValidator,
  dashScopeVideoParameterValidator,
  dashScopeVisionParameterValidator,
} from "./schemas.js";
import { DashScopeVideoAdapter, type DashScopeVideoAdapterDependencies } from "./video-adapter.js";
import { DashScopeVisionAdapter, type DashScopeVisionAdapterDependencies } from "./vision-adapter.js";

const ADAPTER = { id: "dashscope-media", version: "1.0.0" } as const;
const VISION_MODEL_ID = "qwen3.5-plus-2026-02-15";
const VISION_MODEL_VERSION = "2026-02-15";
const IMAGE_MODEL_VERSION = "2026-01-01";

export type DashScopeRegistration = ProviderAdapterRegistration;
export type DashScopeRegistrationDependencies = Omit<DashScopeVisionAdapterDependencies, "concurrency" | "snapshot_id"> & {
  readonly image?: Omit<
    DashScopeImageAdapterDependencies,
    "clock" | "concurrency" | "control" | "media"
  >;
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
      parsed.credential_kind !== "bearer" ||
      parsed.models.length === 0
    ) throw invalidCatalog();

    const expectedModels = dashScopeModels();
    const selected = new Set<string>();
    for (const model of parsed.models) {
      const expected = expectedModels.find((entry) => entry.model_id === model.model_id);
      if (
        expected === undefined ||
        selected.has(model.model_id) ||
        canonicalProviderJson(model) !== canonicalProviderJson(expected)
      ) throw invalidCatalog();
      selected.add(model.model_id);
    }

    return Object.freeze(expectedModels
      .filter((model) => selected.has(model.model_id))
      .map((model) => createDashScopeBinding(parsed.profile_id, model)));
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
  return Object.freeze({
    connection: Object.freeze({ mode: "local-validation" as const }),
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
      return new DashScopeVideoAdapter(context.profile, model, binding, {
        ...dependencies.video,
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
    if (bindings.length !== parsed.models.length) throw invalidRegistration();
    return freezeValue(parsed) as SafeProviderProfileV4;
  } catch { throw invalidRegistration(); }
}

function validModel(profile: SafeProviderProfileV4, model: ModelDescriptor, bindings: readonly DirectMediaModelBinding[]): boolean {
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
    return model.model_id === VISION_MODEL_ID && model.version === VISION_MODEL_VERSION && binding.protocol.operation === "dashscope-vision" && binding.protocol.protocol === "dashscope-vl-sync" && binding.protocol.output_policy === "none" && binding.protocol.submission === "synchronous" && !binding.protocol.supports_cancel;
  }
  if (capability === "video") {
    const expected = videoProtocol(model.model_id);
    const expectedParameters = dashScopeVideoParameterValidator(model.model_id);
    if (expected === undefined || model.version !== expected.version || binding.protocol.operation !== "dashscope-video" || binding.protocol.output_policy !== "dashscope-managed" || binding.protocol.protocol !== expected.protocol || binding.protocol.submission !== "async-task" || !binding.protocol.supports_cancel || canonicalProviderJson(binding.protocol.input_roles) !== canonicalProviderJson(expected.inputRoles)) return false;
    return expectedParameters !== undefined &&
      canonicalProviderJson(model.parameter_schema) === canonicalProviderJson(expectedParameters.parameter_schema) &&
      canonicalProviderJson(binding.parameters.parameter_schema) === canonicalProviderJson(expectedParameters.parameter_schema);
  }
  if (capability !== "image" || model.version !== IMAGE_MODEL_VERSION || binding.protocol.operation !== "dashscope-image" || binding.protocol.output_policy !== "dashscope-managed") return false;
  const expected = imageProtocol(model.model_id);
  if (expected === undefined || binding.protocol.protocol !== expected.protocol || binding.protocol.submission !== expected.submission || binding.protocol.supports_cancel !== expected.supportsCancel || canonicalProviderJson(binding.protocol.input_roles) !== canonicalProviderJson(expected.inputRoles)) return false;
  try {
    const defaults = binding.parameters.parse({});
    const keys = Object.keys(defaults).sort();
    const expectedKeys = expected.inputRoles.length === 0 ? ["watermark"] : ["thinking_mode", "watermark"];
    return canonicalProviderJson(keys) === canonicalProviderJson(expectedKeys) && typeof defaults.watermark === "boolean" && (expected.inputRoles.length === 0 || typeof defaults.thinking_mode === "boolean");
  } catch {
    return false;
  }
}

function assertOperational(profile: SafeProviderProfileV4, model: ModelDescriptor, pinned: SafeProviderProfileV4, bindings: readonly DirectMediaModelBinding[], profileJson: string, capability: "image" | "video" | "vision"): void {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    if (model.capabilities.length !== 1 || model.capabilities[0] !== capability || canonicalProviderJson(parsed) !== profileJson || !pinned.models.some((entry) => canonicalProviderJson(entry) === canonicalProviderJson(model)) || !validModel(parsed, model, bindings)) throw invalidRegistration();
  } catch { throw invalidRegistration(); }
}

function bindingFor(bindings: readonly DirectMediaModelBinding[], model: ModelDescriptor, capability: "image" | "video" | "vision"): DirectMediaModelBinding | undefined {
  return bindings.find((entry) => entry.protocol.model_id === model.model_id && entry.protocol.model_version === model.version && entry.protocol.capability === capability);
}

function imageProtocol(modelId: string): { readonly inputRoles: readonly "reference_image"[]; readonly protocol: string; readonly submission: "async-task" | "synchronous"; readonly supportsCancel: boolean } | undefined {
  switch (modelId) {
    case "wan2.6-t2i": return { inputRoles: [], protocol: "dashscope-image-2.6-sync", submission: "synchronous", supportsCancel: false };
    case "wan2.7-image": return { inputRoles: ["reference_image"], protocol: "dashscope-image-2.7-sync", submission: "synchronous", supportsCancel: false };
    case "wan2.7-image-pro": return { inputRoles: ["reference_image"], protocol: "dashscope-image-2.7-async", submission: "async-task", supportsCancel: true };
    default: return undefined;
  }
}

function videoProtocol(modelId: string): {
  readonly inputRoles: readonly ("driving_audio" | "first_clip" | "first_frame" | "last_frame" | "reference_audio" | "reference_image" | "reference_video")[];
  readonly protocol: string;
  readonly version: string;
} | undefined {
  switch (modelId) {
    case "wan2.6-i2v": return {
      inputRoles: ["first_frame"],
      protocol: "dashscope-video-legacy-first-frame",
      version: "2026-01-01",
    };
    case "wan2.7-i2v-2026-04-25": return {
      inputRoles: ["first_frame", "last_frame", "first_clip", "driving_audio"],
      protocol: "dashscope-video-wan-media",
      version: "2026-04-25",
    };
    case "wan2.7-r2v-2026-06-12": return {
      inputRoles: ["first_frame", "reference_image", "reference_video", "reference_audio"],
      protocol: "dashscope-video-reference",
      version: "2026-06-12",
    };
    case "wan2.7-t2v-2026-06-12": return {
      inputRoles: ["reference_audio"],
      protocol: "dashscope-video-text",
      version: "2026-06-12",
    };
    case "wan2.7-videoedit": return {
      inputRoles: ["first_clip", "reference_image"],
      protocol: "dashscope-video-edit",
      version: "2026-01-01",
    };
    default: return undefined;
  }
}

function capabilitiesFor(profile: SafeProviderProfileV4): readonly ("vision" | "image" | "video")[] {
  const values: Array<"vision" | "image" | "video"> = [];
  if (profile.models.some((model) => model.capabilities.includes("vision"))) values.push("vision");
  if (profile.models.some((model) => model.capabilities.includes("image"))) values.push("image");
  if (profile.models.some((model) => model.capabilities.includes("video"))) values.push("video");
  return Object.freeze(values);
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
        input_roles: ["reference_image", "reference_video"],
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
    const parameters = dashScopeVideoParameterValidator(model.model_id);
    const expected = videoProtocol(model.model_id);
    if (parameters === undefined || expected === undefined) throw invalidCatalog();
    return createDirectMediaModelBinding({
      model,
      parameters,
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

function dashScopeModels(): readonly ModelDescriptor[] {
  const model = (
    modelId: string,
    version: string,
    capabilities: readonly ("image" | "video" | "vision")[],
    inputModalities: ModelDescriptor["input_modalities"],
    outputModalities: ModelDescriptor["output_modalities"],
    parameterSchema: ModelDescriptor["parameter_schema"],
  ): ModelDescriptor => Object.freeze({
    adapter: ADAPTER,
    capabilities: Object.freeze([...capabilities]),
    input_modalities: Object.freeze([...inputModalities]),
    model_id: modelId,
    output_modalities: Object.freeze([...outputModalities]),
    parameter_schema: parameterSchema,
    provider_id: "dashscope",
    verified: true,
    version,
  });
  const visionParameters = dashScopeVisionParameterValidator(VISION_MODEL_ID)!;
  const legacyImageParameters = dashScopeImageParameterValidator("wan2.6-t2i")!;
  const wan27ImageParameters = dashScopeImageParameterValidator("wan2.7-image")!;
  const video = (modelId: string, version: string, inputModalities: ModelDescriptor["input_modalities"]) => {
    const parameters = dashScopeVideoParameterValidator(modelId);
    if (parameters === undefined) throw invalidCatalog();
    return model(modelId, version, ["video"], inputModalities, ["video"], parameters.parameter_schema);
  };
  return Object.freeze([
    model(VISION_MODEL_ID, VISION_MODEL_VERSION, ["vision"], ["text", "image", "video"], ["text", "json"], visionParameters.parameter_schema),
    model("wan2.6-t2i", IMAGE_MODEL_VERSION, ["image"], ["text"], ["image"], legacyImageParameters.parameter_schema),
    model("wan2.7-image", IMAGE_MODEL_VERSION, ["image"], ["text", "image"], ["image"], wan27ImageParameters.parameter_schema),
    model("wan2.7-image-pro", IMAGE_MODEL_VERSION, ["image"], ["text", "image"], ["image"], wan27ImageParameters.parameter_schema),
    video("wan2.6-i2v", "2026-01-01", ["text", "image", "video", "audio"]),
    video("wan2.7-i2v-2026-04-25", "2026-04-25", ["text", "image", "video", "audio"]),
    video("wan2.7-r2v-2026-06-12", "2026-06-12", ["text", "image", "video", "audio"]),
    video("wan2.7-t2v-2026-06-12", "2026-06-12", ["text", "audio"]),
    video("wan2.7-videoedit", "2026-01-01", ["text", "image", "video", "audio"]),
  ]);
}
function freezeValue(value: unknown): unknown { if (Array.isArray(value)) return Object.freeze(value.map(freezeValue)); if (value !== null && typeof value === "object") return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, freezeValue(nested)]))); return value; }

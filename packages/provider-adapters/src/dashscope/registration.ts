import { safeProviderProfileSchema, type ModelDescriptor, type SafeProviderProfile } from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import type { ProviderAdapterContext, ProviderAdapterRegistration } from "../core/registry.js";
import {
  directMediaModelBindingKey,
  directMediaModelBindingMatchesModel,
  verifyDirectMediaModelBinding,
  type DirectMediaModelBinding,
} from "../direct-media/index.js";
import { DashScopeImageAdapter, type DashScopeImageAdapterDependencies } from "./image-adapter.js";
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

export function createDashScopeRegistration(profile: SafeProviderProfile, bindings: readonly DirectMediaModelBinding[], dependencies: DashScopeRegistrationDependencies): DashScopeRegistration {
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
    dispose() {},
    models: pinned.models,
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

function pinProfile(profile: SafeProviderProfile, bindings: readonly DirectMediaModelBinding[]): SafeProviderProfile {
  try {
    const parsed = safeProviderProfileSchema.parse(profile) as SafeProviderProfile;
    if (parsed.adapter.id !== ADAPTER.id || parsed.adapter.version !== ADAPTER.version || parsed.provider_id !== "dashscope" || parsed.endpoint.kind !== "https" || parsed.credential_kind !== "bearer" || parsed.credential_ref === undefined || parsed.models.length === 0 || parsed.models.some((model) => !validModel(parsed, model, bindings))) throw invalidRegistration();
    if (bindings.length !== parsed.models.length) throw invalidRegistration();
    return freezeValue(parsed) as SafeProviderProfile;
  } catch { throw invalidRegistration(); }
}

function validModel(profile: SafeProviderProfile, model: ModelDescriptor, bindings: readonly DirectMediaModelBinding[]): boolean {
  const capability = model.capabilities.length === 1 ? model.capabilities[0] : undefined;
  const binding = capability === "vision" || capability === "image" || capability === "video"
    ? bindingFor(bindings, model, capability)
    : undefined;
  if (model.adapter.id !== ADAPTER.id || model.adapter.version !== ADAPTER.version || model.provider_id !== profile.provider_id || !model.verified || binding === undefined || !directMediaModelBindingMatchesModel(binding, model)) return false;
  if (capability === "vision") {
    return model.model_id === VISION_MODEL_ID && model.version === VISION_MODEL_VERSION && binding.protocol.operation === "dashscope-vision" && binding.protocol.protocol === "dashscope-vl-sync" && binding.protocol.output_policy === "none" && binding.protocol.submission === "synchronous" && !binding.protocol.supports_cancel;
  }
  if (capability === "video") {
    const expected = videoProtocol(model.model_id);
    if (expected === undefined || model.version !== expected.version || binding.protocol.operation !== "dashscope-video" || binding.protocol.output_policy !== "dashscope-managed" || binding.protocol.protocol !== expected.protocol || binding.protocol.submission !== "async-task" || !binding.protocol.supports_cancel || canonicalProviderJson(binding.protocol.input_roles) !== canonicalProviderJson(expected.inputRoles)) return false;
    try {
      const defaults = binding.parameters.parse({});
      const properties = binding.parameters.parameter_schema.properties;
      if (properties === null || Array.isArray(properties) || typeof properties !== "object") return false;
      return canonicalProviderJson(Object.keys(defaults).sort()) === canonicalProviderJson(expected.defaultNames) &&
        canonicalProviderJson(Object.keys(properties).sort()) === canonicalProviderJson(expected.parameterNames) &&
        Number.isSafeInteger(defaults.duration) &&
        typeof defaults.watermark === "boolean" &&
        (model.model_id !== "wan2.6-i2v" || ["single", "multi"].includes(defaults.shot_type as string));
    } catch {
      return false;
    }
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

function assertOperational(profile: SafeProviderProfile, model: ModelDescriptor, pinned: SafeProviderProfile, bindings: readonly DirectMediaModelBinding[], profileJson: string, capability: "image" | "video" | "vision"): void {
  try {
    const parsed = safeProviderProfileSchema.parse(profile) as SafeProviderProfile;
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

const VIDEO_COMMON_PARAMETER_NAMES = Object.freeze([
  "duration",
  "negative_prompt",
  "prompt_extend",
  "ratio",
  "resolution",
  "seed",
  "watermark",
] as const);

function videoProtocol(modelId: string): {
  readonly defaultNames: readonly string[];
  readonly inputRoles: readonly ("driving_audio" | "first_clip" | "first_frame" | "last_frame" | "reference_audio" | "reference_image" | "reference_video")[];
  readonly parameterNames: readonly string[];
  readonly protocol: string;
  readonly version: string;
} | undefined {
  switch (modelId) {
    case "wan2.6-i2v": return {
      defaultNames: ["duration", "shot_type", "watermark"],
      inputRoles: ["first_frame"],
      parameterNames: [...VIDEO_COMMON_PARAMETER_NAMES, "shot_type"].sort(),
      protocol: "dashscope-video-legacy-first-frame",
      version: "2026-01-01",
    };
    case "wan2.7-i2v": return {
      defaultNames: ["duration", "watermark"],
      inputRoles: ["first_frame", "last_frame", "first_clip", "driving_audio"],
      parameterNames: VIDEO_COMMON_PARAMETER_NAMES,
      protocol: "dashscope-video-wan-media",
      version: "2026-01-01",
    };
    case "wan2.7-r2v-2026-06-12": return {
      defaultNames: ["duration", "watermark"],
      inputRoles: ["reference_image", "reference_video", "reference_audio"],
      parameterNames: ["audio", ...VIDEO_COMMON_PARAMETER_NAMES].sort(),
      protocol: "dashscope-video-reference",
      version: "2026-06-12",
    };
    case "wan2.7-t2v": return {
      defaultNames: ["duration", "watermark"],
      inputRoles: [],
      parameterNames: ["audio", ...VIDEO_COMMON_PARAMETER_NAMES].sort(),
      protocol: "dashscope-video-text",
      version: "2026-01-01",
    };
    case "wan2.7-videoedit": return {
      defaultNames: ["duration", "watermark"],
      inputRoles: ["first_clip", "reference_image"],
      parameterNames: VIDEO_COMMON_PARAMETER_NAMES,
      protocol: "dashscope-video-edit",
      version: "2026-01-01",
    };
    default: return undefined;
  }
}

function capabilitiesFor(profile: SafeProviderProfile): readonly ("vision" | "image" | "video")[] {
  const values: Array<"vision" | "image" | "video"> = [];
  if (profile.models.some((model) => model.capabilities.includes("vision"))) values.push("vision");
  if (profile.models.some((model) => model.capabilities.includes("image"))) values.push("image");
  if (profile.models.some((model) => model.capabilities.includes("video"))) values.push("video");
  return Object.freeze(values);
}

function invalidRegistration(): TypeError { return new TypeError("DashScope registration configuration is invalid"); }
function freezeValue(value: unknown): unknown { if (Array.isArray(value)) return Object.freeze(value.map(freezeValue)); if (value !== null && typeof value === "object") return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, freezeValue(nested)]))); return value; }

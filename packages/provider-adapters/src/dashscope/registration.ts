import { safeProviderProfileSchema, type ModelDescriptor, type SafeProviderProfile } from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import type { ProviderAdapterContext, ProviderAdapterRegistration } from "../core/registry.js";
import {
  directMediaModelBindingMatchesModel,
  verifyDirectMediaModelBinding,
  type DirectMediaModelBinding,
} from "../direct-media/index.js";
import { DashScopeVisionAdapter, type DashScopeVisionAdapterDependencies } from "./vision-adapter.js";

const ADAPTER = { id: "dashscope-media", version: "1.0.0" } as const;
const VISION_MODEL_ID = "qwen3.5-plus-2026-02-15";
const VISION_MODEL_VERSION = "2026-02-15";

export type DashScopeRegistration = ProviderAdapterRegistration;
export type DashScopeRegistrationDependencies = Omit<DashScopeVisionAdapterDependencies, "concurrency" | "snapshot_id">;

export function createDashScopeRegistration(profile: SafeProviderProfile, bindings: readonly DirectMediaModelBinding[], dependencies: DashScopeRegistrationDependencies): DashScopeRegistration {
  const pinnedBindings = pinBindings(bindings);
  const pinned = pinProfile(profile, pinnedBindings);
  const profileJson = canonicalProviderJson(pinned);
  return Object.freeze({
    connection: Object.freeze({ mode: "local-validation" as const }),
    createVision(model: ModelDescriptor, context: ProviderAdapterContext) {
      assertOperational(context.profile, model, pinned, pinnedBindings, profileJson);
      const binding = pinnedBindings.find((entry) => entry.protocol.model_id === model.model_id);
      if (binding === undefined) throw invalidRegistration();
      return new DashScopeVisionAdapter(context.profile, model, binding, { ...dependencies, concurrency: context.concurrency, snapshot_id: context.snapshot_id });
    },
    descriptor: Object.freeze({ adapter: ADAPTER, capabilities: Object.freeze(["vision"] as const), config_schema_version: 1 as const, display_name: pinned.display_name, provider_id: pinned.provider_id, transport_kinds: Object.freeze(["https"] as const) }),
    directMediaBindings: pinnedBindings,
    dispose() {},
    models: pinned.models,
  });
}

function pinBindings(bindings: readonly DirectMediaModelBinding[]): readonly DirectMediaModelBinding[] {
  try {
    return Object.freeze(bindings.map((binding) => verifyDirectMediaModelBinding(binding)));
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
  const binding = bindings.find((entry) => entry.protocol.model_id === model.model_id);
  return model.adapter.id === ADAPTER.id && model.adapter.version === ADAPTER.version && model.provider_id === profile.provider_id && model.model_id === VISION_MODEL_ID && model.version === VISION_MODEL_VERSION && model.capabilities.length === 1 && model.capabilities[0] === "vision" && model.verified && binding !== undefined && directMediaModelBindingMatchesModel(binding, model) && binding.protocol.capability === "vision" && binding.protocol.operation === "dashscope-vision" && binding.protocol.protocol === "dashscope-vl-sync" && binding.protocol.output_policy === "none" && binding.protocol.submission === "synchronous" && !binding.protocol.supports_cancel;
}

function assertOperational(profile: SafeProviderProfile, model: ModelDescriptor, pinned: SafeProviderProfile, bindings: readonly DirectMediaModelBinding[], profileJson: string): void {
  try {
    const parsed = safeProviderProfileSchema.parse(profile) as SafeProviderProfile;
    if (canonicalProviderJson(parsed) !== profileJson || !pinned.models.some((entry) => canonicalProviderJson(entry) === canonicalProviderJson(model)) || !validModel(parsed, model, bindings)) throw invalidRegistration();
  } catch { throw invalidRegistration(); }
}

function invalidRegistration(): TypeError { return new TypeError("DashScope registration configuration is invalid"); }
function freezeValue(value: unknown): unknown { if (Array.isArray(value)) return Object.freeze(value.map(freezeValue)); if (value !== null && typeof value === "object") return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, freezeValue(nested)]))); return value; }

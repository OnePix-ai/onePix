import {
  providerConfigSnapshotBodySchema,
  providerProfileIdSchema,
  type ModelDescriptor,
  type ProviderConfigSnapshotBody,
  type ProviderProfileId,
  type SafeProviderProfile,
} from "@onepix/model-ports";

const EDGE_PROVIDER_ID = "edge-speech";
const BUILT_IN_ADAPTER_VERSION = "1.0.0";
const EDGE_MODEL_ID = "edge-read-aloud";
const COMFYUI_PROVIDER_ID = "comfyui.local";
const COMFYUI_ADAPTER_ID = "comfyui";
const COMFYUI_MODEL_ID = "workflow-runtime";
const INVALID_CATALOG_MESSAGE = "Built-in provider catalog is invalid";
const CAPABILITY_ORDER = [
  "text",
  "vision",
  "image",
  "video",
  "speech",
  "workflow",
] as const;
const EDGE_LIMITS = Object.freeze({
  concurrency: 1,
  connect_timeout_ms: 5_000,
  first_byte_timeout_ms: 30_000,
  idle_timeout_ms: 30_000,
  max_attempts: 3,
  retry_base_delay_ms: 250,
  retry_max_delay_ms: 5_000,
  total_timeout_ms: 60_000,
});

export interface ProviderCatalogUpgrade {
  readonly body: ProviderConfigSnapshotBody;
  readonly changed: boolean;
}

export function createEdgeSpeechStarterProfile(
  profileId: ProviderProfileId,
): SafeProviderProfile {
  const adapter = {
    id: EDGE_PROVIDER_ID,
    version: BUILT_IN_ADAPTER_VERSION,
  } as const;
  return {
    adapter,
    credential_kind: "none",
    display_name: "Edge Speech",
    enabled: false,
    endpoint: {
      kind: "edge-speech",
      origin: "https://speech.platform.bing.com",
      proxy: null,
    },
    limits: EDGE_LIMITS,
    models: [{
      adapter,
      capabilities: ["speech"],
      input_modalities: ["text"],
      model_id: EDGE_MODEL_ID,
      output_modalities: ["audio"],
      parameter_schema: {},
      provider_id: EDGE_PROVIDER_ID,
      verified: true,
      version: BUILT_IN_ADAPTER_VERSION,
    }],
    profile_id: providerProfileIdSchema.parse(profileId),
    provider_id: EDGE_PROVIDER_ID,
    result_origins: [],
  };
}

export function upgradeBuiltInProviderCatalog(
  body: ProviderConfigSnapshotBody,
  nextProfileId: () => ProviderProfileId,
): ProviderCatalogUpgrade {
  try {
    const canonical = providerConfigSnapshotBodySchema.parse(
      body,
    ) as ProviderConfigSnapshotBody;
    const edgeMatches = canonical.profiles.filter((profile) =>
      profile.provider_id === EDGE_PROVIDER_ID ||
      profile.adapter.id === EDGE_PROVIDER_ID
    );
    const comfyMatches = canonical.profiles.filter((profile) =>
      profile.provider_id === COMFYUI_PROVIDER_ID ||
      profile.adapter.id === COMFYUI_ADAPTER_ID
    );
    if (
      edgeMatches.length > 1 ||
      comfyMatches.length > 1 ||
      (edgeMatches[0] !== undefined && !isExactEdgeProfile(edgeMatches[0])) ||
      (comfyMatches[0] !== undefined && !isUpgradeableComfyProfile(comfyMatches[0]))
    ) {
      throw catalogInvalid();
    }

    let changed = false;
    let profiles = canonical.profiles.map((profile) => {
      if (profile !== comfyMatches[0]) return profile;
      const model = profile.models[0]!;
      const capabilities = canonicalComfyCapabilities(model);
      if (sameStrings(model.capabilities, capabilities)) return profile;
      changed = true;
      return {
        ...profile,
        models: [{ ...model, capabilities }],
      } satisfies SafeProviderProfile;
    });
    if (edgeMatches.length === 0) {
      profiles = [
        ...profiles,
        createEdgeSpeechStarterProfile(nextProfileId()),
      ];
      changed = true;
    }

    let defaults = canonical.defaults;
    if (defaults.speech === undefined) {
      const candidates = profiles.flatMap((profile) =>
        profile.enabled
          ? profile.models.filter((model) =>
            model.verified && model.capabilities.includes("speech")
          )
          : []
      );
      if (candidates.length === 1) {
        const model = candidates[0]!;
        defaults = {
          ...defaults,
          speech: {
            model_id: model.model_id,
            provider_id: model.provider_id,
          },
        };
        changed = true;
      }
    }

    const upgraded = changed
      ? providerConfigSnapshotBodySchema.parse({
          defaults,
          profiles,
          revision: canonical.revision + 1,
          schema_version: 3,
        }) as ProviderConfigSnapshotBody
      : canonical;
    return deepFreeze({ body: upgraded, changed });
  } catch (error) {
    if (error instanceof TypeError && error.message === INVALID_CATALOG_MESSAGE) {
      throw error;
    }
    throw catalogInvalid();
  }
}

function isExactEdgeProfile(profile: SafeProviderProfile): boolean {
  const model = profile.models[0];
  return profile.provider_id === EDGE_PROVIDER_ID &&
    profile.adapter.id === EDGE_PROVIDER_ID &&
    profile.adapter.version === BUILT_IN_ADAPTER_VERSION &&
    profile.endpoint.kind === "edge-speech" &&
    profile.models.length === 1 &&
    model !== undefined &&
    model.model_id === EDGE_MODEL_ID &&
    model.version === BUILT_IN_ADAPTER_VERSION &&
    model.verified &&
    sameStrings(model.capabilities, ["speech"]) &&
    sameStrings(model.input_modalities, ["text"]) &&
    sameStrings(model.output_modalities, ["audio"]) &&
    Object.keys(model.parameter_schema).length === 0;
}

function isUpgradeableComfyProfile(profile: SafeProviderProfile): boolean {
  const model = profile.models[0];
  return profile.provider_id === COMFYUI_PROVIDER_ID &&
    profile.adapter.id === COMFYUI_ADAPTER_ID &&
    profile.adapter.version === BUILT_IN_ADAPTER_VERSION &&
    profile.endpoint.kind === "comfyui-local" &&
    profile.models.length === 1 &&
    model !== undefined &&
    model.model_id === COMFYUI_MODEL_ID &&
    model.version === BUILT_IN_ADAPTER_VERSION &&
    model.capabilities.includes("workflow") &&
    model.capabilities.every((capability) =>
      capability === "speech" || capability === "workflow"
    ) &&
    new Set(model.capabilities).size === model.capabilities.length &&
    sameStrings(model.input_modalities, ["text", "image", "audio", "video"]) &&
    sameStrings(model.output_modalities, ["image", "audio", "video"]) &&
    Object.keys(model.parameter_schema).length === 0;
}

function canonicalComfyCapabilities(
  model: ModelDescriptor,
): ModelDescriptor["capabilities"] {
  const capabilities = new Set([...model.capabilities, "speech"] as const);
  return CAPABILITY_ORDER.filter((capability) => capabilities.has(capability));
}

function sameStrings(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return left.length === right.length && left.every(
    (value, index) => value === right[index],
  );
}

function catalogInvalid(): TypeError {
  return new TypeError(INVALID_CATALOG_MESSAGE);
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  for (const nested of Object.values(value)) deepFreeze(nested);
  return Object.isFrozen(value) ? value : Object.freeze(value);
}

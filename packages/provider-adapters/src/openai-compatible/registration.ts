import type {
  ModelDescriptor,
  SafeProviderProfile,
} from "@onepix/model-ports";
import { safeProviderProfileSchema } from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import type {
  ProviderAdapterContext,
  ProviderAdapterRegistration,
} from "../core/registry.js";
import {
  OpenAiCompatibleTextAdapter,
  type OpenAiCompatibleAdapterDependencies,
} from "./text-adapter.js";

const ADAPTER = { id: "openai-compatible", version: "1.0.0" } as const;

export interface OpenAiCompatibleRegistration extends ProviderAdapterRegistration {
  testConnection(signal: AbortSignal): Promise<void>;
}

export function createOpenAiCompatibleRegistration(
  profile: SafeProviderProfile,
  dependencies: OpenAiCompatibleAdapterDependencies,
): OpenAiCompatibleRegistration {
  const pinnedProfile = pinProfile(profile);
  const pinnedProfileJson = canonicalProviderJson(pinnedProfile);
  const models = pinnedProfile.models;
  const probeModel = models[0];
  if (probeModel === undefined) throw invalidRegistration();

  return Object.freeze({
    createText(model: ModelDescriptor, context: ProviderAdapterContext) {
      assertOperationalProfile(context.profile, model, pinnedProfileJson);
      return new OpenAiCompatibleTextAdapter(context.profile, model, {
        clock: dependencies.clock,
        concurrency: context.concurrency,
        http: context.http,
        snapshot_id: context.snapshot_id,
      });
    },
    descriptor: Object.freeze({
      adapter: ADAPTER,
      capabilities: Object.freeze(["text"] as const),
      config_schema_version: 1 as const,
      display_name: pinnedProfile.display_name,
      provider_id: pinnedProfile.provider_id,
      transport_kinds: Object.freeze(["https"] as const),
    }),
    dispose() {},
    models,
    testConnection(signal: AbortSignal) {
      return new OpenAiCompatibleTextAdapter(
        pinnedProfile,
        probeModel,
        dependencies,
      ).testConnection(signal);
    },
  });
}

function pinProfile(profile: SafeProviderProfile): SafeProviderProfile {
  try {
    const parsed = safeProviderProfileSchema.parse(profile) as SafeProviderProfile;
    assertCompatibleProfile(parsed);
    return freezeValue(parsed) as SafeProviderProfile;
  } catch {
    throw invalidRegistration();
  }
}

function assertOperationalProfile(
  profile: SafeProviderProfile,
  model: ModelDescriptor,
  pinnedProfileJson: string,
): void {
  try {
    const parsed = safeProviderProfileSchema.parse(profile) as SafeProviderProfile;
    assertCompatibleProfile(parsed);
    if (canonicalProviderJson(parsed) !== pinnedProfileJson) throw invalidRegistration();
    const operationalModel = parsed.models.find(({ model_id }) => model_id === model.model_id);
    if (
      operationalModel === undefined ||
      canonicalProviderJson(operationalModel) !== canonicalProviderJson(model)
    ) {
      throw invalidRegistration();
    }
  } catch {
    throw invalidRegistration();
  }
}

function assertCompatibleProfile(profile: SafeProviderProfile): void {
  if (
    profile.adapter.id !== ADAPTER.id ||
    profile.adapter.version !== ADAPTER.version ||
    profile.endpoint.kind !== "https" ||
    profile.models.length === 0 ||
    profile.models.some((model) =>
      model.adapter.id !== ADAPTER.id ||
      model.adapter.version !== ADAPTER.version ||
      model.provider_id !== profile.provider_id ||
      !model.capabilities.includes("text")
    )
  ) {
    throw invalidRegistration();
  }
}

function invalidRegistration(): TypeError {
  return new TypeError("OpenAI-compatible registration configuration is invalid");
}

function freezeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return Object.freeze(value.map((entry) => freezeValue(entry)));
  }
  if (value !== null && typeof value === "object") {
    return Object.freeze(Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, freezeValue(entry)]),
    ));
  }
  return value;
}

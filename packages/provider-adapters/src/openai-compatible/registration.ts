import type {
  ModelDescriptor,
  SafeProviderProfile,
} from "@onepix/model-ports";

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
  assertCompatibleProfile(profile);
  const models = Object.freeze([...profile.models]);
  const probeModel = models[0];
  if (probeModel === undefined) throw invalidRegistration();

  return Object.freeze({
    createText(model: ModelDescriptor, context: ProviderAdapterContext) {
      return new OpenAiCompatibleTextAdapter(profile, model, {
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
      display_name: profile.display_name,
      provider_id: profile.provider_id,
      transport_kinds: Object.freeze(["https"] as const),
    }),
    dispose() {},
    models,
    testConnection(signal: AbortSignal) {
      return new OpenAiCompatibleTextAdapter(
        profile,
        probeModel,
        dependencies,
      ).testConnection(signal);
    },
  });
}

function assertCompatibleProfile(profile: SafeProviderProfile): void {
  if (
    profile.adapter.id !== ADAPTER.id ||
    profile.adapter.version !== ADAPTER.version ||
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

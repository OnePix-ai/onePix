import type {
  ModelDescriptor,
  SafeProviderProfileV4,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import type {
  ProviderAdapterContext,
  ProviderAdapterRegistration,
} from "../core/registry.js";
import {
  LlmTextAdapter,
  snapshotLlmAdapterDependencies,
  type LlmAdapterDependencies,
} from "./adapter.js";
import { supportsLlmImageInput, type LlmProtocolBinding } from "./binding.js";
import { hasBailianWorkspace } from "./bailian.js";
import { createChatVisionBinding, createChatVisionPort } from "./vision.js";
import { LlmModelCatalogClient } from "./model-catalog.js";
import {
  assertBindingMatchesAdapterProfile,
  assertBindingMatchesProfile,
} from "./request.js";
import {
  pinLlmBinding,
  pinLlmModel,
  pinLlmProfile,
} from "./runtime-snapshot.js";

export function createLlmRegistration(
  profileValue: SafeProviderProfileV4,
  bindingValue: LlmProtocolBinding,
  dependencies: LlmAdapterDependencies,
): ProviderAdapterRegistration {
  return createRegistration(
    profileValue,
    bindingValue,
    dependencies,
    "remote-safe",
  );
}

export function createDormantLlmRegistration(
  profileValue: SafeProviderProfileV4,
  bindingValue: LlmProtocolBinding,
  dependencies: LlmAdapterDependencies,
): ProviderAdapterRegistration {
  try {
    const profile = pinLlmProfile(profileValue);
    if (profile.enabled) throw invalidRegistration();
    return createRegistration(
      profile,
      bindingValue,
      dependencies,
      "local-validation",
    );
  } catch {
    throw invalidRegistration();
  }
}

export function createLlmLocalValidationRegistration(
  profileValue: SafeProviderProfileV4,
  bindingValue: LlmProtocolBinding,
  dependencies: LlmAdapterDependencies,
): ProviderAdapterRegistration {
  return createRegistration(
    profileValue,
    bindingValue,
    dependencies,
    "local-validation",
  );
}

function createRegistration(
  profileValue: SafeProviderProfileV4,
  bindingValue: LlmProtocolBinding,
  dependencies: LlmAdapterDependencies,
  mode: "local-validation" | "remote-safe",
): ProviderAdapterRegistration {
  try {
    const pinnedDependencies = snapshotLlmAdapterDependencies(dependencies);
    const profile = pinLlmProfile(profileValue);
    const binding = pinLlmBinding(bindingValue);
    assertCompatibleProfile(profile, binding, mode);
    const pinnedProfileJson = canonicalProviderJson(profile);
    const models = profile.models;
    const hasTextModels = models.length > 0;
    const visionModels = models.filter(model => model.capabilities.includes("vision"));
    if (visionModels.length && !supportsLlmImageInput(binding)) throw invalidRegistration();
    const createText = (modelValue: ModelDescriptor, context: ProviderAdapterContext) => {
      const { model, profile: operationalProfile } = assertOperationalProfile(
        context.profile, modelValue, profile, binding, pinnedProfileJson, mode,
      );
      return new LlmTextAdapter(operationalProfile, model, binding, {
        clock: pinnedDependencies.clock,
        concurrency: context.concurrency,
        http: context.http,
        ...(pinnedDependencies.resources ? { resources: pinnedDependencies.resources } : {}),
        snapshot_id: context.snapshot_id,
      });
    };
    const legacyQwen = profile.template_id === "alibaba-qwen" && !hasBailianWorkspace(profile);
    const connection = mode === "remote-safe" && !legacyQwen
      ? Object.freeze({
        mode,
        probe: (signal: AbortSignal) => new LlmModelCatalogClient(
          profile,
          binding,
          pinnedDependencies,
        ).testConnection(signal),
      })
      : Object.freeze({ mode: "local-validation" as const });

    return Object.freeze({
      connection,
      ...(hasTextModels ? { createText } : {}),
      ...(visionModels.length ? {
        directMediaBindings: Object.freeze(visionModels.map(model => createChatVisionBinding(profile, model, binding))),
        createVision(model: ModelDescriptor, context: ProviderAdapterContext) {
          const pinned = pinLlmModel(model);
          if (!pinned.capabilities.includes("vision")) throw invalidRegistration();
          return createChatVisionPort(profile, pinned, createText(pinned, context));
        },
      } : {}),
      descriptor: Object.freeze({
        adapter: profile.adapter,
        capabilities: Object.freeze(visionModels.length ? ["text", "vision"] as const : hasTextModels ? ["text"] as const : []),
        config_schema_version: 1 as const,
        display_name: profile.display_name,
        provider_id: profile.provider_id,
        transport_kinds: Object.freeze([
          profile.endpoint.kind === "local-http" ? "local-http" : "https",
        ] as const),
      }),
      dispose() {},
      models,
      profile_id: profile.profile_id,
    });
  } catch {
    throw invalidRegistration();
  }
}

function assertOperationalProfile(
  profileValue: SafeProviderProfileV4,
  modelValue: ModelDescriptor,
  pinnedProfile: SafeProviderProfileV4,
  binding: LlmProtocolBinding,
  pinnedProfileJson: string,
  mode: "local-validation" | "remote-safe",
): Readonly<{ model: ModelDescriptor; profile: SafeProviderProfileV4 }> {
  try {
    const profile = pinLlmProfile(profileValue);
    const model = pinLlmModel(modelValue);
    assertCompatibleProfile(profile, binding, mode);
    if (canonicalProviderJson(profile) !== pinnedProfileJson) throw invalidRegistration();
    const matching = profile.models.filter(({ model_id }) => model_id === model.model_id);
    if (
      matching.length !== 1 ||
      canonicalProviderJson(matching[0]) !== canonicalProviderJson(model) ||
      canonicalProviderJson(profile) !== canonicalProviderJson(pinnedProfile)
    ) {
      throw invalidRegistration();
    }
    return Object.freeze({ model, profile });
  } catch {
    throw invalidRegistration();
  }
}

function assertCompatibleProfile(
  profile: SafeProviderProfileV4,
  binding: LlmProtocolBinding,
  mode: "local-validation" | "remote-safe",
): void {
  if (mode === "local-validation") {
    assertBindingMatchesAdapterProfile(binding, profile);
  } else {
    assertBindingMatchesProfile(binding, profile);
  }
  if (
    profile.models.some((model) =>
      model.adapter.id !== profile.adapter.id ||
      model.adapter.version !== profile.adapter.version ||
      model.provider_id !== profile.provider_id ||
      !model.capabilities.includes("text")
    )
  ) {
    throw invalidRegistration();
  }
}

function invalidRegistration(): TypeError {
  return new TypeError("LLM registration configuration is invalid");
}

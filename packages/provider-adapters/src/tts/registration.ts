import { retainedSpeechConfiguration } from "./speech-configuration.js";
import type {
  ModelDescriptor,
  SafeProviderProfileV4,
} from "@onepix/model-ports";

import { assertProfileMatchesTemplate } from "../catalog/profile-template.js";
import { canonicalProviderJson } from "../core/canonical-json.js";
import type {
  ProviderAdapterContext,
  ProviderAdapterRegistration,
} from "../core/registry.js";
import { ProviderSpeechAdapter } from "../speech/provider-speech-adapter.js";
import {
  DirectTtsAdapter,
  snapshotDirectTtsAdapterDependencies,
  type DirectTtsAdapterDependencies,
} from "./adapter.js";
import type { DirectTtsProtocolBinding } from "./binding.js";
import { directTtsProtocolBindingForProfile } from "./catalog.js";
import {
  pinTtsBinding,
  pinTtsModel,
  pinTtsProfile,
} from "./runtime-snapshot.js";

export interface DirectTtsRegistrationOptions extends DirectTtsAdapterDependencies {
  readonly binding: DirectTtsProtocolBinding;
  readonly profile: SafeProviderProfileV4;
}

export function createDirectTtsRegistration(
  options: DirectTtsRegistrationOptions,
): ProviderAdapterRegistration {
  try {
    const profile = assertProfileMatchesTemplate(pinTtsProfile(options.profile));
    const binding = pinTtsBinding(options.binding);
    const dependencies = snapshotDirectTtsAdapterDependencies({
      clock: options.clock,
      concurrency: options.concurrency,
      finalizer: options.finalizer,
      http: options.http,
      snapshot_id: options.snapshot_id,
    });
    const catalogBinding = directTtsProtocolBindingForProfile(profile);
    if (
      canonicalProviderJson(binding) !== canonicalProviderJson(catalogBinding) ||
      !profile.enabled ||
      profile.models.some((model) =>
        !model.verified ||
        model.provider_id !== profile.provider_id ||
        model.adapter.id !== profile.adapter.id ||
        model.adapter.version !== profile.adapter.version ||
        !model.capabilities.includes("speech") ||
        !model.input_modalities.includes("text") ||
        !model.output_modalities.includes("audio")
      )
    ) {
      throw invalidRegistration();
    }
    const profileJson = canonicalProviderJson(profile);
    const modelsById = new Map(profile.models.map(model => [model.model_id, canonicalProviderJson(model)]));

    function createSpeech(modelValue: ModelDescriptor, context: ProviderAdapterContext): ProviderSpeechAdapter {
      const operationalProfile = assertProfileMatchesTemplate(pinTtsProfile(context.profile));
      const operationalModel = pinTtsModel(modelValue);
      if (
        canonicalProviderJson(operationalProfile) !== profileJson ||
        modelsById.get(operationalModel.model_id) !== canonicalProviderJson(operationalModel) ||
        context.snapshot_id !== dependencies.snapshot_id
      ) {
        throw invalidRegistration();
      }
      return new ProviderSpeechAdapter({
        adapter: operationalProfile.adapter,
        inner: new DirectTtsAdapter(operationalProfile, operationalModel, binding, dependencies),
        model_id: operationalModel.model_id,
        provider_id: operationalProfile.provider_id,
      });
    }

    return Object.freeze({
      speech_configurations: Object.fromEntries(profile.models.map(model => [
        model.model_id, retainedSpeechConfiguration(profile, model, binding),
      ])),
      connection: Object.freeze({ mode: "local-validation" as const }),
      ...(profile.models.length > 0 ? { createSpeech } : {}),
      descriptor: Object.freeze({
        adapter: profile.adapter,
        capabilities: Object.freeze(profile.models.length > 0 ? ["speech"] as const : []),
        config_schema_version: 1 as const,
        display_name: profile.display_name,
        provider_id: profile.provider_id,
        transport_kinds: Object.freeze([
          profile.endpoint.kind === "local-http" ? "local-http" : "https",
        ] as const),
      }),
      dispose() {},
      models: profile.models,
      profile_id: profile.profile_id,
    });
  } catch {
    throw invalidRegistration();
  }
}

function invalidRegistration(): TypeError {
  return new TypeError("Direct TTS registration configuration is invalid");
}

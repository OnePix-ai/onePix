import {initialCatalog} from "./voice-catalog.js";
import {speechConfigurationSchema} from "@onepix/model-ports";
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
    const model = profile.models[0];
    if (
      canonicalProviderJson(binding) !== canonicalProviderJson(catalogBinding) ||
      !profile.enabled ||
      profile.models.length !== 1 ||
      model === undefined ||
      !model.verified ||
      model.provider_id !== profile.provider_id ||
      model.adapter.id !== profile.adapter.id ||
      model.adapter.version !== profile.adapter.version ||
      !model.capabilities.includes("speech") ||
      !model.input_modalities.includes("text") ||
      !model.output_modalities.includes("audio")
    ) {
      throw invalidRegistration();
    }
    new DirectTtsAdapter(profile, model, binding, dependencies);
    const profileJson = canonicalProviderJson(profile);
    const pinnedModelJson = canonicalProviderJson(model);

    const voices=initialCatalog(profile,model,binding),speed=binding.request_codec==="gemini-tts"||binding.request_codec==="mimo-audio-chat"?{min:1,max:1}:binding.request_codec==="elevenlabs"?{min:0.7,max:1.2}:{min:0.5,max:2};
    const configuration=speechConfigurationSchema.parse({voice_ids:voices.catalog?.voices.map(voice=>voice.voice_id)??null,custom_voice_id_allowed:voices.custom_voice_id_allowed,speed,reference_audio:false});
    return Object.freeze({
      speech_configurations:{[model.model_id]:configuration},
      connection: Object.freeze({ mode: "local-validation" as const }),
      createSpeech(modelValue: ModelDescriptor, context: ProviderAdapterContext) {
        const operationalProfile = assertProfileMatchesTemplate(pinTtsProfile(context.profile));
        const operationalModel = pinTtsModel(modelValue);
        if (
          canonicalProviderJson(operationalProfile) !== profileJson ||
          canonicalProviderJson(operationalModel) !== pinnedModelJson ||
          context.snapshot_id !== dependencies.snapshot_id
        ) {
          throw invalidRegistration();
        }
        const direct = new DirectTtsAdapter(
          operationalProfile,
          operationalModel,
          binding,
          {
            clock: dependencies.clock,
            concurrency: dependencies.concurrency,
            finalizer: dependencies.finalizer,
            http: dependencies.http,
            snapshot_id: dependencies.snapshot_id,
          },
        );
        return new ProviderSpeechAdapter({
          adapter: operationalProfile.adapter,
          inner: direct,
          model_id: operationalModel.model_id,
          provider_id: operationalProfile.provider_id,
        });
      },
      descriptor: Object.freeze({
        adapter: profile.adapter,
        capabilities: Object.freeze(["speech"] as const),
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

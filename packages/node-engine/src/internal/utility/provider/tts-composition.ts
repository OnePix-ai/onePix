import type {
  ModelDescriptor,
  ProviderConfigSnapshot,
  SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  assertProfileMatchesTemplate,
  canonicalProviderJson,
  createDirectTtsRegistration,
  createTtsVoiceCatalogSource,
  directTtsProtocolBindingForProfile,
  listTtsProviderBindings,
  verifyProviderConfigSnapshot,
  type DirectSpeechAudioFinalizerPort,
  type DirectTtsHttpTransport,
  type ProviderAdapterRegistration,
  type ProviderConcurrencyRegistry,
  type ProviderSemaphoreClock,
  type TtsVoiceCatalogSource,
} from "@onepix/provider-adapters";

export interface UtilityTtsRegistrationInput {
  readonly clock?: ProviderSemaphoreClock;
  readonly concurrency?: ProviderConcurrencyRegistry;
  readonly finalizer?: DirectSpeechAudioFinalizerPort;
  readonly http?: DirectTtsHttpTransport;
  readonly profile: SafeProviderProfileV4;
  readonly snapshot: ProviderConfigSnapshot;
}

const directTtsTemplateIdentities = Object.freeze(
  listTtsProviderBindings().flatMap((binding) => binding.kind === "direct-http"
    && binding.template_id !== "aliyun-token-plan-personal"
    ? [Object.freeze({
        template_id: binding.template_id,
        template_version: binding.template_version,
      })]
    : []),
);

export function isUtilityTtsTemplateIdentity(
  profile: Pick<SafeProviderProfileV4, "template_id" | "template_version">,
): boolean {
  return directTtsTemplateIdentities.some((identity) =>
    profile.template_id === identity.template_id &&
    profile.template_version === identity.template_version
  );
}

export function createUtilityTtsRegistration(
  input: UtilityTtsRegistrationInput,
): ProviderAdapterRegistration {
  const snapshot = verifyProviderConfigSnapshot(input.snapshot);
  const selected = snapshot.profiles.filter(
    ({ profile_id }) => profile_id === input.profile.profile_id,
  );
  if (
    selected.length !== 1 ||
    canonicalProviderJson(selected[0]) !== canonicalProviderJson(input.profile)
  ) {
    throw invalidComposition();
  }
  const profile = assertProfileMatchesTemplate(selected[0]!);
  const binding = directTtsProtocolBindingForProfile(profile);
  const model = profile.models.find(({ capabilities }) =>
    capabilities.includes("speech")
  );
  if (
    profile.adapter.id !== "direct-tts" ||
    profile.adapter.version !== "1.0.0" ||
    model === undefined ||
    profile.models.length !== 1 ||
    model.provider_id !== profile.provider_id ||
    model.adapter.id !== profile.adapter.id ||
    model.adapter.version !== profile.adapter.version ||
    !model.capabilities.includes("speech") ||
    !model.input_modalities.includes("text") ||
    !model.output_modalities.includes("audio")
  ) {
    throw invalidComposition();
  }
  if (!profile.enabled) return createDormantRegistration(profile);
  if (
    input.clock === undefined ||
    input.concurrency === undefined ||
    input.finalizer === undefined ||
    input.http === undefined
  ) {
    throw invalidComposition();
  }
  return createDirectTtsRegistration({
    binding,
    clock: input.clock,
    concurrency: input.concurrency,
    finalizer: input.finalizer,
    http: input.http,
    profile,
    snapshot_id: snapshot.snapshot_id,
  });
}

export function createUtilityTtsVoiceCatalogSource(
  input: UtilityTtsRegistrationInput,
  modelValue: ModelDescriptor,
): TtsVoiceCatalogSource | undefined {
  const snapshot = verifyProviderConfigSnapshot(input.snapshot);
  const selected = snapshot.profiles.filter(
    ({ profile_id }) => profile_id === input.profile.profile_id,
  );
  if (
    selected.length !== 1 ||
    canonicalProviderJson(selected[0]) !== canonicalProviderJson(input.profile)
  ) {
    throw invalidComposition();
  }
  const profile = assertProfileMatchesTemplate(selected[0]!);
  const binding = directTtsProtocolBindingForProfile(profile);
  const model = profile.models.find(({ model_id }) =>
    model_id === modelValue.model_id
  );
  if (!profile.enabled) return undefined;
  if (
    model === undefined ||
    canonicalProviderJson(model) !== canonicalProviderJson(modelValue) ||
    !model.capabilities.includes("speech") ||
    input.clock === undefined ||
    input.concurrency === undefined ||
    input.http === undefined
  ) {
    throw invalidComposition();
  }
  return createTtsVoiceCatalogSource(profile, model, binding, {
    clock: input.clock,
    concurrency: input.concurrency,
    http: input.http,
    snapshot_id: snapshot.snapshot_id,
  });
}

function createDormantRegistration(
  profile: SafeProviderProfileV4,
): ProviderAdapterRegistration {
  return Object.freeze({
    connection: Object.freeze({ mode: "local-validation" as const }),
    createSpeech(): never {
      throw new TypeError("Dormant direct TTS profile is unavailable");
    },
    descriptor: Object.freeze({
      adapter: profile.adapter,
      capabilities: Object.freeze(["speech" as const]),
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
}

function invalidComposition(): TypeError {
  return new TypeError("Utility direct TTS composition is invalid");
}

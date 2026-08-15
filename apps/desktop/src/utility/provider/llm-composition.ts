import type {
  ProviderConfigSnapshot,
  SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  assertProfileMatchesTemplate,
  canonicalProviderJson,
  createDormantLlmRegistration,
  createLlmRegistration,
  listLlmProtocolBindings,
  llmProtocolBindingForProfile,
  LlmTextAdapter,
  providerTemplateById,
  verifyProviderConfigSnapshot,
  type ProviderAdapterRegistration,
  type ProviderConcurrencyRegistry,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import type { ProviderHttpTransport } from "@onepix/provider-adapters/node";

export interface UtilityLlmRegistrationInput {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: ProviderHttpTransport;
  readonly profile: SafeProviderProfileV4;
  readonly snapshot: ProviderConfigSnapshot;
}

const namedLlmTemplateIdentities = Object.freeze(
  listLlmProtocolBindings().map(({ template_id, template_version }) =>
    Object.freeze({ template_id, template_version })
  ),
);

export function isUtilityLlmTemplateIdentity(
  profile: Pick<SafeProviderProfileV4, "template_id" | "template_version">,
): boolean {
  return namedLlmTemplateIdentities.some((identity) =>
    profile.template_id === identity.template_id &&
    profile.template_version === identity.template_version
  );
}

export function createUtilityLlmRegistration(
  input: UtilityLlmRegistrationInput,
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
  const binding = llmProtocolBindingForProfile(profile);
  const dependencies = {
    clock: input.clock,
    concurrency: input.concurrency,
    http: input.http,
    snapshot_id: snapshot.snapshot_id,
  };
  return profile.enabled
    ? createLlmRegistration(profile, binding, dependencies)
    : createDormantLlmRegistration(profile, binding, dependencies);
}

export function createUtilityLlmModelRefresher(
  input: UtilityLlmRegistrationInput,
): ((signal: AbortSignal) => Promise<readonly import("@onepix/model-ports").ModelDescriptor[]>) |
  undefined {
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
  const binding = llmProtocolBindingForProfile(profile);
  const template = providerTemplateById(profile.template_id);
  if (template.model_catalog === undefined) {
    if (binding.models_path !== null) throw invalidComposition();
    return undefined;
  }
  if (
    template.model_catalog.mode !== "refreshable" ||
    template.model_catalog.max_models !== 10_000 ||
    binding.models_path === null
  ) {
    throw invalidComposition();
  }
  if (!profile.enabled) return undefined;
  const model = profile.models[0];
  if (model === undefined) throw invalidComposition();
  return (signal: AbortSignal) => new LlmTextAdapter(profile, model, binding, {
    clock: input.clock,
    concurrency: input.concurrency,
    http: input.http,
    snapshot_id: snapshot.snapshot_id,
  }).refreshModels(signal);
}

function invalidComposition(): TypeError {
  return new TypeError("Utility LLM composition is invalid");
}

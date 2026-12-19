import { z } from "zod";
import {retainedTokenPlanSpeechVoiceIds} from "../token-plan/speech-voices.js";
import { dashScopeSpeechVoices } from "../dashscope/speech.js";

import {
  voiceCatalogSchema,
  voiceDescriptorSchema,
  type ModelDescriptor,
  type SafeProviderProfileV4,
  type VoiceCatalog,
  type VoiceDescriptor,
} from "@onepix/model-ports";

import { assertProfileMatchesTemplate } from "../catalog/profile-template.js";
import { canonicalProviderJson } from "../core/canonical-json.js";
import {
  ProviderConcurrencyRegistry,
  type ProviderSemaphoreClock,
} from "../core/semaphore.js";
import { parseBoundedProviderJson } from "../llm/response.js";
import type { DirectTtsProtocolBinding } from "./binding.js";
import { directTtsProtocolBindingForProfile } from "./catalog.js";
import type { DirectTtsHttpTransport } from "./http.js";
import { buildTtsVoiceCatalogRequest } from "./request.js";
import { pinTtsBinding, pinTtsModel, pinTtsProfile } from "./runtime-snapshot.js";

export interface TtsVoiceCatalogResult {
  readonly catalog: VoiceCatalog | null;
  readonly custom_voice_id_allowed: boolean;
}

export interface TtsVoiceCatalogDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: DirectTtsHttpTransport;
  readonly snapshot_id: string;
}

export interface TtsVoiceCatalogSource {
  list(): TtsVoiceCatalogResult;
  refresh(signal: AbortSignal): Promise<TtsVoiceCatalogResult>;
}

const azureVoiceSchema = z.object({
  DisplayName: z.string().min(1).max(256).optional(),
  Locale: z.string().min(1).max(32).optional(),
  LocalName: z.string().min(1).max(256).optional(),
  ShortName: z.string().min(1).max(256),
}).passthrough();
const elevenVoiceSchema = z.object({
  name: z.string().min(1).max(256).optional(),
  voice_id: z.string().min(1).max(256),
}).passthrough();
const elevenListSchema = z.object({
  voices: z.array(elevenVoiceSchema).max(10_000),
}).passthrough();
const minimaxVoiceSchema = z.object({
  voice_id: z.string().min(1).max(256),
  voice_name: z.string().min(1).max(256).optional(),
}).passthrough();
const minimaxListSchema = z.object({
  base_resp: z.object({
    status_code: z.number().int(),
    status_msg: z.string().max(512),
  }).passthrough(),
  system_voice: z.array(minimaxVoiceSchema).max(10_000).optional(),
  voice_cloning: z.array(minimaxVoiceSchema).max(10_000).optional(),
  voice_generation: z.array(minimaxVoiceSchema).max(10_000).optional(),
}).passthrough();

const GOOGLE_VOICES = Object.freeze([
  "Achernar", "Achird", "Algenib", "Algieba", "Alnilam", "Aoede",
  "Autonoe", "Callirrhoe", "Charon", "Despina", "Enceladus", "Erinome",
  "Fenrir", "Gacrux", "Iapetus", "Kore", "Laomedeia", "Leda", "Orus",
  "Puck", "Pulcherrima", "Rasalgethi", "Sadachbia", "Sadaltager", "Schedar",
  "Sulafat", "Umbriel", "Vindemiatrix", "Zephyr", "Zubenelgenubi",
]);
const XIAOMI_VOICES = Object.freeze([
  ["mimo_default", "MiMo Default", []],
  ["冰糖", "冰糖", ["zh-CN"]],
  ["茉莉", "茉莉", ["zh-CN"]],
  ["苏打", "苏打", ["zh-CN"]],
  ["白桦", "白桦", ["zh-CN"]],
  ["Mia", "Mia", ["en-US"]],
  ["Chloe", "Chloe", ["en-US"]],
  ["Milo", "Milo", ["en-US"]],
  ["Dean", "Dean", ["en-US"]],
] as const);

export function createTtsVoiceCatalogSource(
  profileValue: SafeProviderProfileV4,
  modelValue: ModelDescriptor,
  bindingValue: DirectTtsProtocolBinding,
  dependencies: TtsVoiceCatalogDependencies,
): TtsVoiceCatalogSource {
  const profile = assertProfileMatchesTemplate(pinTtsProfile(profileValue));
  const model = pinTtsModel(modelValue);
  const binding = pinTtsBinding(bindingValue);
  const catalogBinding = directTtsProtocolBindingForProfile(profile);
  const selected = profile.models.filter(({ model_id }) => model_id === model.model_id);
  if (
    canonicalProviderJson(binding) !== canonicalProviderJson(catalogBinding) ||
    selected.length !== 1 ||
    canonicalProviderJson(selected[0]) !== canonicalProviderJson(model) ||
    !profile.enabled ||
    !(dependencies.concurrency instanceof ProviderConcurrencyRegistry) ||
    typeof dependencies.snapshot_id !== "string"
  ) {
    throw invalidCatalog();
  }
  const initial = initialCatalog(profile, model, binding);
  return Object.freeze({
    list: () => initial,
    refresh: async (signal: AbortSignal) => {
      if (!(signal instanceof AbortSignal)) throw invalidCatalog();
      if (binding.voice_catalog !== "remote") return initial;
      const deadlineAtMs = dependencies.clock.now() + profile.limits.total_timeout_ms;
      if (!Number.isSafeInteger(deadlineAtMs)) throw invalidCatalog();
      return dependencies.concurrency.run(
        `${dependencies.snapshot_id}:${profile.profile_id}:speech`,
        profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        async () => {
          const request = buildTtsVoiceCatalogRequest(binding, profile, {
            deadline_at_ms: deadlineAtMs,
            now_ms: dependencies.clock.now(),
          });
          const response = await dependencies.http.request(request, signal);
          if (response.status < 200 || response.status >= 300) throw invalidCatalog();
          const voices = parseRemoteVoices(binding, profile, model, response.body);
          return result(catalog(profile, model, voices), false);
        },
      );
    },
  });
}

export function initialCatalog(
  profile: SafeProviderProfileV4,
  model: ModelDescriptor,
  binding: DirectTtsProtocolBinding,
): TtsVoiceCatalogResult {
  if (binding.voice_catalog === "remote") return result(null, false);
  if (binding.voice_catalog === "validated-id") {
    return result(catalog(profile, model, []), true);
  }
  if (binding.provider_id === "dashscope") {
    // Catalogs sort by display name. Keep the default ahead of other locales
    // for Agent auto-selection while also accepting existing custom IDs.
    const system = dashScopeSpeechVoices(profile, model).map(([id, name, locales], index) =>
      descriptor(profile, model, id, index === 0 ? `★ ${name}` : name, locales)
    );
    return result(catalog(profile, model, system), true);
  }
  const voices = binding.provider_id === "google-gemini-tts"
    ? GOOGLE_VOICES.map((voiceId) => descriptor(profile, model, voiceId, voiceId, []))
    : binding.provider_id === "xiaomi-mimo-tts"
    ? XIAOMI_VOICES.map(([voiceId, displayName, locales]) =>
        descriptor(profile, model, voiceId, displayName, locales)
      )
    : binding.provider_id === "aliyun-token-plan"
    ? retainedTokenPlanSpeechVoiceIds(model).map(voiceId=>descriptor(
        profile,
        model,
        voiceId,
        voiceId,
        voiceId==="longanhuan_v3.6"?["zh-CN"]:["zh-CN","en"],
      ))
    : [];
  if (voices.length === 0) throw invalidCatalog();
  return result(catalog(profile, model, voices), false);
}

function parseRemoteVoices(
  binding: DirectTtsProtocolBinding,
  profile: SafeProviderProfileV4,
  model: ModelDescriptor,
  body: Uint8Array,
): readonly VoiceDescriptor[] {
  const parsed = parseBoundedProviderJson(body);
  let candidates: readonly VoiceDescriptor[];
  if (binding.provider_id === "azure-ai-speech") {
    candidates = z.array(azureVoiceSchema).max(10_000).parse(parsed).map((voice) =>
      descriptor(
        profile,
        model,
        voice.ShortName,
        voice.LocalName ?? voice.DisplayName ?? voice.ShortName,
        voice.Locale === undefined ? [] : [voice.Locale],
      )
    );
  } else if (binding.provider_id === "elevenlabs") {
    candidates = elevenListSchema.parse(parsed).voices.map((voice) =>
      descriptor(profile, model, voice.voice_id, voice.name ?? voice.voice_id, [])
    );
  } else if (binding.provider_id === "minimax-tts") {
    const response = minimaxListSchema.parse(parsed);
    if (response.base_resp.status_code !== 0) throw invalidCatalog();
    candidates = [
      ...(response.system_voice ?? []),
      ...(response.voice_cloning ?? []),
      ...(response.voice_generation ?? []),
    ].map((voice) =>
      descriptor(profile, model, voice.voice_id, voice.voice_name ?? voice.voice_id, [])
    );
  } else {
    throw invalidCatalog();
  }
  const unique = new Map<string, VoiceDescriptor>();
  for (const voice of candidates) {
    if (!unique.has(voice.voice_id)) unique.set(voice.voice_id, voice);
  }
  if (unique.size > 10_000) throw invalidCatalog();
  return Object.freeze([...unique.values()]);
}

function descriptor(
  profile: SafeProviderProfileV4,
  model: ModelDescriptor,
  voiceId: string,
  displayName: string,
  locales: readonly string[],
): VoiceDescriptor {
  return voiceDescriptorSchema.parse({
    display_name: displayName,
    locales: [...locales],
    model_id: model.model_id,
    profile_id: profile.profile_id,
    provider_id: profile.provider_id,
    verified: true,
    voice_id: voiceId,
  });
}

function catalog(
  profile: SafeProviderProfileV4,
  model: ModelDescriptor,
  voices: readonly VoiceDescriptor[],
): VoiceCatalog {
  return voiceCatalogSchema.parse({
    model_id: model.model_id,
    profile_id: profile.profile_id,
    provider_id: profile.provider_id,
    revision: 1,
    schema_version: 1,
    stale: false,
    voices: [...voices],
  });
}

function result(
  catalogValue: VoiceCatalog | null,
  customVoiceIdAllowed: boolean,
): TtsVoiceCatalogResult {
  return Object.freeze({
    catalog: catalogValue,
    custom_voice_id_allowed: customVoiceIdAllowed,
  });
}

function invalidCatalog(): TypeError {
  return new TypeError("Direct TTS voice catalog is invalid");
}

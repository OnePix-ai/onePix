import { Buffer } from "node:buffer";
import { z } from "zod";
import {
  modelDescriptorSchema, safeProviderProfileV4Schema, speechConfigurationSchema,
  voiceCatalogSchema, type ModelDescriptor, type SafeProviderProfileV4, type SpeechConfiguration,
} from "@onepix/model-ports";
import { canonicalProviderJson } from "../core/canonical-json.js";
import { parseBoundedProviderJson } from "../core/provider-json.js";
import type { TtsVoiceCatalogSource } from "../tts/voice-catalog.js";

export const ARK_AGENT_PLAN_SPEECH_MODEL_ID = "doubao-seed-tts-2.0";
export const ARK_AGENT_PLAN_SPEECH_TARGET = "https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional";
export const ARK_AGENT_PLAN_SPEECH_RESOURCE_ID = "seed-tts-2.0";
// Only voices shown in the dedicated Agent Plan voice examples are admitted.
export const ARK_AGENT_PLAN_SPEECH_VOICE_IDS = Object.freeze([
  "zh_female_vv_uranus_bigtts", "zh_female_gaolengyujie_uranus_bigtts",
]);
export const MAX_ARK_AGENT_PLAN_SPEECH_BODY_BYTES = 64 * 1024 * 1024;
const MAX_AUDIO_BYTES = 32 * 1024 * 1024;
const MAX_JSONL_ROWS = 8192;
const encoder = new TextEncoder();
const packetSchema = z.object({ code: z.union([z.literal(0), z.literal(20000000)]), data: z.string().max(1024 * 1024).nullable().optional() }).passthrough();

export function pinArkAgentPlanSpeechIdentity(profileValue: unknown, modelValue: unknown): { readonly profile: SafeProviderProfileV4; readonly model: ModelDescriptor } {
  const profile = safeProviderProfileV4Schema.parse(profileValue), model = modelDescriptorSchema.parse(modelValue);
  const selected = profile.models.filter(entry => entry.model_id === model.model_id);
  if (profile.provider_id !== "volcengine-agent-plan" || profile.adapter.id !== "volcengine-agent-plan" || profile.adapter.version !== "1.0.0" ||
      profile.template_id !== "volcengine-agent-plan" || profile.template_version !== 1 || !profile.enabled || !profile.credential_ref || profile.credential_kind !== "bearer" ||
      profile.endpoint.kind !== "https" || profile.endpoint.origin !== "https://ark.cn-beijing.volces.com" || profile.endpoint.proxy !== null || profile.config.base_path !== "/api/plan/v3" ||
      model.model_id !== ARK_AGENT_PLAN_SPEECH_MODEL_ID || model.provider_id !== profile.provider_id || canonicalProviderJson(model.adapter) !== canonicalProviderJson(profile.adapter) || !model.verified ||
      canonicalProviderJson(model.capabilities) !== '["speech"]' || canonicalProviderJson(model.input_modalities) !== '["text"]' || canonicalProviderJson(model.output_modalities) !== '["audio"]' ||
      selected.length !== 1 || canonicalProviderJson(selected[0]) !== canonicalProviderJson(model)) throw new TypeError("Invalid Ark Agent Plan speech identity");
  return { profile, model };
}

export function arkAgentPlanSpeechConfiguration(): SpeechConfiguration {
  const result = speechConfigurationSchema.parse({ voice_ids: [...ARK_AGENT_PLAN_SPEECH_VOICE_IDS], custom_voice_id_allowed: false, speed: { min: 0.5, max: 2 }, reference_audio: false });
  Object.freeze(result.voice_ids); Object.freeze(result.speed); return Object.freeze(result);
}

export function createArkAgentPlanSpeechVoiceCatalogSource(profileValue: SafeProviderProfileV4, modelValue: ModelDescriptor): TtsVoiceCatalogSource {
  const { profile, model } = pinArkAgentPlanSpeechIdentity(profileValue, modelValue);
  const catalog = voiceCatalogSchema.parse({ schema_version: 1, revision: 1, stale: false, profile_id: profile.profile_id, provider_id: profile.provider_id, model_id: model.model_id,
    voices: ARK_AGENT_PLAN_SPEECH_VOICE_IDS.map(voice_id => ({ voice_id, display_name: voice_id, locales: ["zh-CN"], verified: true, profile_id: profile.profile_id, provider_id: profile.provider_id, model_id: model.model_id })) });
  const result = Object.freeze({ catalog, custom_voice_id_allowed: false });
  return Object.freeze({ list: () => result, async refresh(signal: AbortSignal) { signal.throwIfAborted(); return result; } });
}

/** Chunked HTTP JSONL only. A complete success marker must follow all audio. */
export function decodeArkAgentPlanSpeechResponse(body: Uint8Array): Uint8Array {
  if (!(body instanceof Uint8Array) || !body.byteLength || body.byteLength > MAX_ARK_AGENT_PLAN_SPEECH_BODY_BYTES) throw new TypeError("Invalid Ark Agent Plan speech output");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(body), chunks: Uint8Array[] = [];
  let offset = 0, rows = 0, total = 0, complete = false;
  try {
    while (offset < text.length) {
      if (++rows > MAX_JSONL_ROWS) throw new TypeError("Invalid Ark Agent Plan speech output");
      const newline = text.indexOf("\n", offset), end = newline < 0 ? text.length : newline;
      const line = text.slice(offset, end).trim(); offset = end + 1;
      if (!line) continue;
      if (complete || line.length > 1024 * 1024) throw new TypeError("Invalid Ark Agent Plan speech output");
      const packet = packetSchema.parse(parseBoundedProviderJson(encoder.encode(line)));
      if (packet.code === 20000000) {
        if (packet.data) throw new TypeError("Invalid Ark Agent Plan speech output");
        complete = true; continue;
      }
      if (!packet.data) continue;
      if (packet.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(packet.data)) throw new TypeError("Invalid Ark Agent Plan speech output");
      const chunk = new Uint8Array(Buffer.from(packet.data, "base64"));
      chunks.push(chunk);
      if (Buffer.from(chunk).toString("base64") !== packet.data || !chunk.length || (total += chunk.length) > MAX_AUDIO_BYTES) throw new TypeError("Invalid Ark Agent Plan speech output");
    }
    if (!complete || !total) throw new TypeError("Invalid Ark Agent Plan speech output");
    const audio = new Uint8Array(total); let cursor = 0;
    for (const chunk of chunks) { audio.set(chunk, cursor); cursor += chunk.length; }
    return audio;
  } finally { for (const chunk of chunks) chunk.fill(0); }
}

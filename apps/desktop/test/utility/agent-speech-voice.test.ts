import { voiceCatalogSchema } from "@onepix/model-ports";
import { describe, expect, test, vi } from "vitest";

import { resolveAgentSpeechVoiceId } from "../../src/utility/agent/speech-voice.js";

const selection = {
  model_id: "qwen-audio-3.0-tts-plus",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "aliyun-token-plan",
} as const;
const catalog = voiceCatalogSchema.parse({
  model_id: selection.model_id,
  profile_id: selection.profile_id,
  provider_id: selection.provider_id,
  revision: 1,
  schema_version: 1,
  stale: false,
  voices: [{
    display_name: "Long An Huan",
    locales: ["zh-CN"],
    model_id: selection.model_id,
    profile_id: selection.profile_id,
    provider_id: selection.provider_id,
    verified: true,
    voice_id: "longanhuan_v3.6",
  }],
});

describe("resolveAgentSpeechVoiceId", () => {
  test("uses the selected model catalog default when the Agent omitted a voice", async () => {
    const listVoices = vi.fn(async () => ({
      catalog,
      custom_voice_id_allowed: false,
    }));

    await expect(resolveAgentSpeechVoiceId(
      { listVoices },
      selection,
      undefined,
    )).resolves.toBe("longanhuan_v3.6");
    expect(listVoices).toHaveBeenCalledWith(
      selection.profile_id,
      selection.model_id,
    );
  });

  test("accepts only catalogued voices when custom IDs are disabled", async () => {
    const host = {
      listVoices: vi.fn(async () => ({
        catalog,
        custom_voice_id_allowed: false,
      })),
    };

    await expect(resolveAgentSpeechVoiceId(
      host,
      selection,
      "longanhuan_v3.6",
    )).resolves.toBe("longanhuan_v3.6");
    await expect(resolveAgentSpeechVoiceId(
      host,
      selection,
      "voice-from-another-provider",
    )).resolves.toBeUndefined();
  });

  test("preserves an explicit voice when the selected provider allows custom IDs", async () => {
    const host = {
      listVoices: vi.fn(async () => ({
        catalog: null,
        custom_voice_id_allowed: true,
      })),
    };

    await expect(resolveAgentSpeechVoiceId(
      host,
      selection,
      "custom-voice",
    )).resolves.toBe("custom-voice");
    await expect(resolveAgentSpeechVoiceId(
      host,
      selection,
      undefined,
    )).resolves.toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";

import {
  speechRequestSchema,
  voiceCatalogSchema,
  voiceDescriptorSchema,
  voiceIdSchema,
} from "@onepix/model-ports";

const PROFILE_ID = "provider_profile_01j00000000000000000000000";
const PROVIDER_ID = "elevenlabs";
const MODEL_ID = "eleven_multilingual_v2";

function voice(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    display_name: "Narrator",
    locales: ["en-US", "zh-CN"],
    model_id: MODEL_ID,
    profile_id: PROFILE_ID,
    provider_id: PROVIDER_ID,
    verified: true,
    voice_id: "voice-a",
    ...overrides,
  };
}

function catalog(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    model_id: MODEL_ID,
    profile_id: PROFILE_ID,
    provider_id: PROVIDER_ID,
    revision: 1,
    schema_version: 1,
    stale: false,
    voices: [
      voice({ display_name: "Zulu", voice_id: "voice-z" }),
      voice({ display_name: "Alpha", voice_id: "voice-a" }),
    ],
    ...overrides,
  };
}

describe("profile-scoped voice contracts", () => {
  it("clones, sorts, and freezes voices bound to one exact profile and model", () => {
    const source = catalog();
    const parsed = voiceCatalogSchema.parse(source);

    expect(parsed.voices.map(({ voice_id }) => voice_id)).toEqual([
      "voice-a",
      "voice-z",
    ]);
    expect(parsed).not.toBe(source);
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.voices)).toBe(true);
    expect(Object.isFrozen(parsed.voices[0])).toBe(true);
  });

  it("rejects a voice whose profile, provider, or model differs from its catalog", () => {
    for (const mismatch of [
      voice({ profile_id: "provider_profile_01j00000000000000000000001" }),
      voice({ provider_id: "other-provider" }),
      voice({ model_id: "other-model" }),
    ]) {
      expect(() => voiceCatalogSchema.parse(catalog({ voices: [mismatch] })))
        .toThrow();
    }
  });

  it("rejects duplicate voice IDs, duplicate locales, and excess fields", () => {
    expect(() => voiceCatalogSchema.parse(catalog({
      voices: [voice(), voice({ display_name: "Duplicate" })],
    }))).toThrow();
    expect(() => voiceDescriptorSchema.parse(voice({ locales: ["en-US", "en-US"] })))
      .toThrow();
    expect(() => voiceDescriptorSchema.parse(voice({ secret: "not-safe" })))
      .toThrow();
  });

  it.each([
    "https://voice.example/a",
    "../voice",
    "api_key=secret",
    "voice?token=x",
    "line\nbreak",
    "credential_01j00000000000000000000000",
  ])("rejects unsafe voice ID %s", (voiceId) => {
    expect(() => voiceIdSchema.parse(voiceId)).toThrow();
  });

  it("uses the same safe voice identity at the Speech request boundary", () => {
    const base = {
      budget: { max_duration_seconds: 60, max_text_characters: 100 },
      correlation_id: "correlation_0123456789abcdefghijklmnop",
      format: "wav",
      speed: 1,
      task_id: "20260819_120000_voice",
      text: "onePix speech",
    } as const;

    expect(speechRequestSchema.parse({ ...base, voice: "voice-a" }).voice)
      .toBe("voice-a");
    expect(() => speechRequestSchema.parse({ ...base, voice: "../voice" }))
      .toThrow();
  });
});

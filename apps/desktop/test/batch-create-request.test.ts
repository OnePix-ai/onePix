import type { DesktopBatchCreateInputV2 } from "@onepix/contracts/batch";
import { describe, expect, expectTypeOf, it } from "vitest";

import { createBatchInput } from
  "../src/renderer/src/features/tasks/batch-create-request.js";

const PROFILE = "provider_profile_01j00000000000000000000000";
const exact = (capability: "image" | "speech" | "text", model_id: string) => ({
  entry: { alias: `${capability} alias`, capability, enabled: true, model_display_name: model_id, model_id, profile_id: PROFILE, provider_display_name: `${capability} provider`, provider_id: `${capability}-provider`, verified: true },
  selection: { model_id, profile_id: PROFILE, provider_id: `${capability}-provider` },
});
const text = exact("text", "text-model");
const speech = exact("speech", "speech-model");
const image = exact("image", "image-model");
const catalog = [
  text.entry,
  { ...speech.entry, voice_catalog: "profile-scoped" as const },
  image.entry,
  { ...image.entry, capability: "video" as const },
];
const voiceAuthority = {
  result: {
    catalog: {
      model_id: speech.selection.model_id,
      profile_id: speech.selection.profile_id,
      provider_id: speech.selection.provider_id,
      revision: 1,
      schema_version: 1 as const,
      stale: false,
      voices: [{
        display_name: "Narrator",
        locales: ["en-US"],
        model_id: speech.selection.model_id,
        profile_id: speech.selection.profile_id,
        provider_id: speech.selection.provider_id,
        verified: true,
        voice_id: "voice-a",
      }],
    },
    custom_voice_id_allowed: false,
  },
  selection: speech.selection,
  voice_id: "voice-a",
};

describe("Batch Create request", () => {
  it("owns one exact Text, Speech, and visual selection in strict V2", () => {
    const input = createBatchInput({
      catalog,
      narrationMaxWords: 24,
      narrationMinWords: 8,
      nScenes: 3,
      speech: { mode: "direct", selection: speech.selection, voice_id: "voice-a" },
      text: " Alpha\nBeta ",
      textSelection: text.selection,
      titlePrefix: " Series ",
      visual: { ...image.selection, max_prompt_words: 60, min_prompt_words: 30 },
      voiceAuthority,
    });
    expect(input).toMatchObject({
      configuration: {
        speech: { selection: { profile_id: PROFILE }, voice_id: "voice-a" },
        text_selection: { profile_id: PROFILE },
        visual: { profile_id: PROFILE },
      },
      schema_version: 2,
      topics: ["Alpha", "Beta"],
    });
    expectTypeOf(input).toEqualTypeOf<DesktopBatchCreateInputV2>();
  });

  it("rejects a voice outside the exact profile-scoped catalog", () => {
    expect(() => createBatchInput({
      catalog,
      narrationMaxWords: 24,
      narrationMinWords: 8,
      nScenes: 3,
      speech: {
        mode: "direct",
        selection: speech.selection,
        voice_id: "voice-forged",
      },
      text: "Alpha",
      textSelection: text.selection,
      titlePrefix: "",
      visual: image.selection,
      voiceAuthority,
    })).toThrow();
  });

  it("does not reuse custom-voice authority across exact profiles", () => {
    expect(() => createBatchInput({
      catalog,
      narrationMaxWords: 24,
      narrationMinWords: 8,
      nScenes: 3,
      speech: {
        mode: "direct",
        selection: speech.selection,
        voice_id: "custom-voice",
      },
      text: "Alpha",
      textSelection: text.selection,
      titlePrefix: "",
      visual: image.selection,
      voiceAuthority: {
        result: { catalog: null, custom_voice_id_allowed: true },
        selection: {
          ...speech.selection,
          profile_id: "provider_profile_01j00000000000000000000009",
        },
        voice_id: "custom-voice",
      },
    })).toThrow();
  });

  it("rejects a stale exact selection instead of substituting another profile", () => {
    expect(() => createBatchInput({
      catalog: catalog.map((entry) => entry.capability === "speech"
        ? { ...entry, verified: false }
        : entry),
      narrationMaxWords: 24,
      narrationMinWords: 8,
      nScenes: 3,
      speech: { mode: "direct", selection: speech.selection },
      text: "Alpha",
      textSelection: text.selection,
      titlePrefix: "",
      visual: image.selection,
      voiceAuthority,
    })).toThrow();
  });
});


it("uses the selected speech codec's fixed rate for batch children", () => {
  const result = createBatchInput({ catalog: catalog.map(e => e.capability === "speech" ? { ...e, speech_speed: { default: 1, minimum: 1, maximum: 1 } } : e),
    narrationMaxWords: 24, narrationMinWords: 8, nScenes: 1, speech: { mode: "direct", selection: speech.selection, speed: 1.2, voice_id: "voice-a" },
    text: "Alpha", textSelection: text.selection, titlePrefix: "", visual: { ...image.selection, max_prompt_words: 60, min_prompt_words: 30 }, voiceAuthority });
  expect(result.configuration.speech?.speed).toBe(1);
});

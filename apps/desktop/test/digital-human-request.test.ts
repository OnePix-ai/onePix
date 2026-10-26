import { resourceRefSchema } from "@onepix/domain";
import { describe, expect, it } from "vitest";

import { createDigitalHumanPipelineRequest } from
  "../src/renderer/src/features/tasks/digital-human-request.js";

const TASK_ID = "task_digital_human_request";
const character = resourceRefSchema.parse({
  digest: "1".repeat(64),
  id: `res_${"0".repeat(25)}1`,
  schema_version: 1,
  task_id: TASK_ID,
});
const product = resourceRefSchema.parse({
  digest: "2".repeat(64),
  id: `res_${"0".repeat(25)}2`,
  schema_version: 1,
  task_id: TASK_ID,
});
const PROFILE = "provider_profile_01j00000000000000000000000";
const selected = (provider_id: string, model_id: string) => ({
  model_id, profile_id: PROFILE, provider_id,
});
const TEXT = selected("text-provider", "text-model");
const SPEECH = selected("speech-provider", "speech-model");
const PRESENTER = selected("image-provider", "presenter-model");
const VIDEO = selected("video-provider", "video-model");
const CATALOG = [
  { alias: "Text Production", capability: "text" as const, enabled: true, model_display_name: TEXT.model_id, ...TEXT, provider_display_name: "Text Provider", verified: true },
  { alias: "Speech Production", capability: "speech" as const, enabled: true, model_display_name: SPEECH.model_id, ...SPEECH, provider_display_name: "Speech Provider", verified: true, voice_catalog: "profile-scoped" as const },
  { alias: "Image Production", capability: "image" as const, enabled: true, model_display_name: PRESENTER.model_id, ...PRESENTER, provider_display_name: "Image Provider", verified: true },
  { alias: "Video Production", capability: "video" as const, enabled: true, model_display_name: VIDEO.model_id, ...VIDEO, provider_display_name: "Video Provider", verified: true },
];
const VOICE_AUTHORITY = {
  result: {
    catalog: {
      model_id: SPEECH.model_id,
      profile_id: SPEECH.profile_id,
      provider_id: SPEECH.provider_id,
      revision: 1,
      schema_version: 1 as const,
      stale: false,
      voices: [{
        display_name: "Narrator",
        locales: ["zh-CN"],
        model_id: SPEECH.model_id,
        profile_id: SPEECH.profile_id,
        provider_id: SPEECH.provider_id,
        verified: true,
        voice_id: "zh-CN-YunjianNeural",
      }],
    },
    custom_voice_id_allowed: false,
  },
  selection: SPEECH,
  voice_id: "zh-CN-YunjianNeural",
};

function exactDraft() {
  return {
    catalog: CATALOG,
    speech: { mode: "direct" as const, selection: SPEECH, speed: 1.2, voice_id: "zh-CN-YunjianNeural" },
    textSelection: TEXT,
    videoSelection: VIDEO,
    voiceAuthority: VOICE_AUTHORITY,
  };
}

describe("Digital Human renderer request", () => {
  it("builds the exact normalized product request and preserves supplied narration priority", () => {
    const request = createDigitalHumanPipelineRequest({
      character,
      ...exactDraft(),
      mode: "product",
      presenterSelection: PRESENTER,
      product,
      productName: "  OnePix Camera  ",
      script: "  Use this supplied narration.  ",
    });
    expect(request).toMatchObject({ pipeline_id: "digital-human", pipeline_version: "1.0.0", schema_version: 1 });
    expect(request.input).toMatchObject({
      schema_version: 2,
      presenter: {
        parameters: {},
        selection: PRESENTER,
      },
      product_name: "OnePix Camera",
      script: "Use this supplied narration.",
      video: {
        parameters: {},
        selection: VIDEO,
      },
      speech: { selection: SPEECH },
      text_selection: TEXT,
    });
  });

  it("accepts product-name-only input and rejects incomplete custom input", () => {
    expect(createDigitalHumanPipelineRequest({
      character,
      ...exactDraft(),
      mode: "product",
      presenterSelection: PRESENTER,
      product,
      productName: "OnePix Camera",
      script: "",
    }).input).toMatchObject({ product_name: "OnePix Camera", script: "" });
    expect(() => createDigitalHumanPipelineRequest({
      character,
      ...exactDraft(),
      mode: "custom",
      productName: "",
      script: "   ",
    })).toThrow();
  });

  it("does not require or validate a presenter for custom mode", () => {
    const withoutPresenter = {
      ...exactDraft(),
      catalog: CATALOG.filter((entry) => entry.capability !== "image"),
    };

    expect(createDigitalHumanPipelineRequest({
      character,
      ...withoutPresenter,
      mode: "custom",
      productName: "",
      script: "Narration",
    }).input).not.toHaveProperty("presenter");
    expect(() => createDigitalHumanPipelineRequest({
      character,
      ...withoutPresenter,
      mode: "product",
      presenterSelection: undefined as never,
      product,
      productName: "OnePix Camera",
      script: "",
    })).toThrow();
  });

  it("rejects a capability mismatch before task IPC", () => {
    expect(() => createDigitalHumanPipelineRequest({
      character,
      ...exactDraft(),
      mode: "custom",
      productName: "",
      script: "Narration",
      textSelection: VIDEO,
    })).toThrow();
  });

  it("rejects a voice outside the exact profile-scoped catalog", () => {
    expect(() => createDigitalHumanPipelineRequest({
      character,
      ...exactDraft(),
      mode: "custom",
      productName: "",
      script: "Narration",
      speech: {
        mode: "direct",
        selection: SPEECH,
        voice_id: "voice-forged",
      },
    })).toThrow();
  });
});


it("uses the selected speech codec's fixed rate for avatar narration", () => {
  const result = createDigitalHumanPipelineRequest({ ...exactDraft(), catalog: CATALOG.map(e => e.capability === "speech" ? { ...e, speech_speed: { default: 1, minimum: 1, maximum: 1 } } : e),
    character, mode: "custom", productName: "", script: "Original narration" });
  expect(result.input).toMatchObject({ speech: { speed: 1 } });
});

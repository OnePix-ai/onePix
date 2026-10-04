import type { StandardDraftInputV2 } from "@onepix/application";
import { templateBundleRefSchema } from "@onepix/domain";
import { describe, expect, it } from "vitest";

import { createQuickCreatePipelineRequest } from
  "../src/renderer/src/features/tasks/quick-create-request.js";

const PROFILE = "provider_profile_01j00000000000000000000000";
const TEMPLATE = templateBundleRefSchema.parse({
  digest: "a".repeat(64), id: "onepix.1080x1920.test", version: "1.0.0",
});
const selection = (model_id: string, provider_id: string) => ({
  model_id, profile_id: PROFILE, provider_id,
});
const textSelection = selection("text-model", "text-provider");
const speechSelection = selection("speech-model", "speech-provider");
const visualSelection = selection("image-model", "image-provider");
const catalog = [
  { alias: "Text Production", capability: "text" as const, enabled: true, model_display_name: "text-model", ...textSelection, provider_display_name: "Text Provider", verified: true },
  { alias: "Speech Production", capability: "speech" as const, enabled: true, model_display_name: "speech-model", ...speechSelection, provider_display_name: "Speech Provider", speech_speed: { default: 1, maximum: 1, minimum: 1 }, verified: true, voice_catalog: "profile-scoped" as const },
  { alias: "Image Production", capability: "image" as const, enabled: true, model_display_name: "image-model", ...visualSelection, provider_display_name: "Image Provider", verified: true },
];
const voiceAuthority = {
  result: {
    catalog: {
      model_id: speechSelection.model_id,
      profile_id: speechSelection.profile_id,
      provider_id: speechSelection.provider_id,
      revision: 1,
      schema_version: 1 as const,
      stale: false,
      voices: [{
        display_name: "Narrator",
        locales: ["en-US"],
        model_id: speechSelection.model_id,
        profile_id: speechSelection.profile_id,
        provider_id: speechSelection.provider_id,
        verified: true,
        voice_id: "voice-a",
      }],
    },
    custom_voice_id_allowed: false,
  },
  selection: speechSelection,
  voice_id: "voice-a",
};

const draft: StandardDraftInputV2 = {
  mode: "generate",
  n_scenes: 2,
  schema_version: 2,
  speech: { mode: "direct", selection: speechSelection, voice_id: "voice-a" },
  template: TEMPLATE,
  text: "Create two scenes.",
  text_selection: textSelection,
  visual: visualSelection,
};

describe("Quick Create request", () => {
  it("creates automatic silent work without a speech provider or voice configuration", () => {
    const { speech: _speech, template: _template, ...silent } = draft;
    const request = createQuickCreatePipelineRequest({ ...silent, authoring: { schema_version: 1, narration: false, visual_kind: "image" } }, {
      catalog: catalog.filter(entry => entry.capability !== "speech"), defaultTemplate: TEMPLATE,
    });
    expect(request.input).toMatchObject({ speech: null, authoring: { narration: false } });
    expect((request.input as { authoring: object }).authoring).not.toHaveProperty("recipe");
  });
  it("preserves every exact profile in a strict Standard V2 request", () => {
    const request = createQuickCreatePipelineRequest(draft, {
      catalog,
      defaultTemplate: TEMPLATE,
      voiceAuthority,
    });
    expect(request.input).toMatchObject({
      schema_version: 2,
      speech: { selection: { profile_id: PROFILE } },
      text_selection: { profile_id: PROFILE },
      visual: { profile_id: PROFILE },
    });
  });

  it("rejects a voice outside the exact profile-scoped catalog", () => {
    expect(() => createQuickCreatePipelineRequest({
      ...draft,
      speech: { ...draft.speech!, voice_id: "voice-forged" },
    }, {
      catalog,
      defaultTemplate: TEMPLATE,
      voiceAuthority,
    })).toThrow();
  });

  it("replaces a reused speech speed that the selected provider cannot honor", () => {
    const request = createQuickCreatePipelineRequest({
      ...draft,
      speech: { ...draft.speech!, speed: 1.2 },
    }, {
      catalog,
      defaultTemplate: TEMPLATE,
      voiceAuthority,
    });

    expect(request.input).toMatchObject({ speech: { speed: 1 } });
  });

  it("rejects legacy, unavailable, and capability-mismatched selections", () => {
    expect(() => createQuickCreatePipelineRequest({
      ...draft,
      text_selection: { model_id: "text-model", provider_id: "text-provider" },
    } as unknown as StandardDraftInputV2, { catalog, defaultTemplate: TEMPLATE })).toThrow();
    expect(() => createQuickCreatePipelineRequest(draft, {
      catalog: catalog.map((entry) => entry.capability === "text"
        ? { ...entry, enabled: false }
        : entry),
      defaultTemplate: TEMPLATE,
    })).toThrow();
    expect(() => createQuickCreatePipelineRequest({
      ...draft,
      text_selection: visualSelection,
    }, { catalog, defaultTemplate: TEMPLATE })).toThrow();
  });
});

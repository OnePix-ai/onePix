import { templateSummarySchema } from "@onepix/contracts";
import { resourceRefSchema } from "@onepix/domain";
import { describe, expect, it } from "vitest";

import { createAssetPipelineRequest } from "../src/renderer/src/features/tasks/asset-create-request.js";

const template = templateSummarySchema.parse({
  agentMetadata: {
    compatibleInputs: [],
    summary: "Asset staging layout",
    tags: ["asset-first"],
    visualTraits: ["portrait"],
  },
  canvas: { dpr: 1, height: 1920, width: 1080 },
  category: "image",
  digest: "a".repeat(64),
  displayName: "Asset Composer",
  hidden: true,
  id: "onepix.1080x1920.asset-default",
  parameters: {},
  version: "1.0.0",
});

function resource(index: number) {
  return resourceRefSchema.parse({
    digest: String(index).repeat(64),
    id: `res_01j0000000000000000000000${String(index)}`,
    schema_version: 1,
    task_id: "task_asset_a",
  });
}
const PROFILE = "provider_profile_01j00000000000000000000000";
const selected = (provider_id: string, model_id: string) => ({
  model_id, profile_id: PROFILE, provider_id,
});
const ANALYSIS = selected("vision-provider", "vision-model");
const TEXT = selected("text-provider", "text-model");
const SPEECH = selected("speech-provider", "speech-model");
const CATALOG = [
  { alias: "Vision Production", capability: "vision" as const, enabled: true, model_display_name: ANALYSIS.model_id, ...ANALYSIS, provider_display_name: "Vision Provider", verified: true },
  { alias: "Text Production", capability: "text" as const, enabled: true, model_display_name: TEXT.model_id, ...TEXT, provider_display_name: "Text Provider", verified: true },
  { alias: "Speech Production", capability: "speech" as const, enabled: true, model_display_name: SPEECH.model_id, ...SPEECH, provider_display_name: "Speech Provider", verified: true, voice_catalog: "profile-scoped" as const },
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
        locales: [],
        model_id: SPEECH.model_id,
        profile_id: SPEECH.profile_id,
        provider_id: SPEECH.provider_id,
        verified: true,
        voice_id: "voice-a",
      }],
    },
    custom_voice_id_allowed: false,
  },
  selection: SPEECH,
  voice_id: "voice-a",
};

function exactDraft() {
  return {
    analysisSelection: ANALYSIS,
    catalog: CATALOG,
    concurrency: 1,
    speech: { mode: "direct" as const, selection: SPEECH, voice_id: "voice-a" },
    textSelection: TEXT,
    voiceAuthority: VOICE_AUTHORITY,
  };
}

describe("Asset Create request", () => {
  it("builds one exact normalized asset-based@1.0.0 request", () => {
    const request = createAssetPipelineRequest({
      assets: [
        { display_name: "portrait.webp", kind: "image", resource: resource(1) },
        { display_name: "motion.mp4", kind: "video", resource: resource(2) },
      ],
      ...exactDraft(),
      concurrency: 4,
      intent: "Build a calm visual story.",
      targetDurationSeconds: 45,
      template,
      title: "Quiet collection",
    });
    expect(request).toMatchObject({ pipeline_id: "asset-based", pipeline_version: "1.0.0", schema_version: 1 });
    expect(request.input).toMatchObject({
      analysis_selection: ANALYSIS,
      execution: { runninghub_concurrency: 4 },
      schema_version: 2,
      speech: { selection: SPEECH },
      text_selection: TEXT,
    });
  });

  it("rejects empty assets and any template other than the exact asset template", () => {
    expect(() => createAssetPipelineRequest({
      assets: [],
      ...exactDraft(),
      intent: "",
      targetDurationSeconds: 30,
      template,
      title: "",
    })).toThrow();

    expect(() => createAssetPipelineRequest({
      assets: [{ display_name: "portrait.webp", kind: "image", resource: resource(1) }],
      ...exactDraft(),
      intent: "",
      targetDurationSeconds: 30,
      template: { ...template, id: "onepix.1080x1920.image-editorial" },
      title: "",
    })).toThrow();
  });

  it("rejects a stale analysis profile instead of using a default", () => {
    expect(() => createAssetPipelineRequest({
      assets: [{ display_name: "portrait.webp", kind: "image", resource: resource(1) }],
      ...exactDraft(),
      catalog: CATALOG.map((entry) => entry.capability === "vision"
        ? { ...entry, enabled: false }
        : entry),
      intent: "",
      targetDurationSeconds: 30,
      template,
      title: "",
    })).toThrow();
  });

  it("rejects a voice outside the exact profile-scoped catalog", () => {
    expect(() => createAssetPipelineRequest({
      assets: [{ display_name: "portrait.webp", kind: "image", resource: resource(1) }],
      ...exactDraft(),
      intent: "",
      speech: { mode: "direct", selection: SPEECH, voice_id: "voice-forged" },
      targetDurationSeconds: 30,
      template,
      title: "",
    })).toThrow();
  });
});


it("uses the selected speech codec's fixed rate for asset narration", () => {
  const result = createAssetPipelineRequest({ ...exactDraft(), catalog: CATALOG.map(e => e.capability === "speech" ? { ...e, speech_speed: { default: 1, minimum: 1, maximum: 1 } } : e),
    assets: [{ display_name: "source.png", kind: "image", resource: resource(1) }], intent: "Original", targetDurationSeconds: 15, template, title: "Original" });
  expect(result.input).toMatchObject({ speech: { speed: 1 } });
});

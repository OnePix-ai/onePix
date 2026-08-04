import { describe, expect, it } from "vitest";

import {
  assetBasedDraftInputSchema,
  assetBasedInputSchema,
  createAssetBasedInput,
} from "@onepix/application";
import { resourceRefSchema, templateBundleRefSchema } from "@onepix/domain";

const taskId = "task_asset_based";
const analysis = {
  model_id: "qwen-vl-max",
  provider_id: "dashscope",
};
const template = templateBundleRefSchema.parse({
  digest: "a".repeat(64),
  id: "onepix.1080x1920.asset-default",
  version: "1.0.0",
});

function resource(index: number, owner = taskId) {
  return resourceRefSchema.parse({
    digest: index.toString(16).padStart(64, "0"),
    id: `res_${index.toString(36).padStart(26, "0")}`,
    schema_version: 1,
    task_id: owner,
  });
}

function asset(index: number, kind: "image" | "video" = "image") {
  return {
    display_name: `${index}.${kind === "image" ? "png" : "mp4"}`,
    kind,
    resource: resource(index),
  } as const;
}

describe("AssetBased application contracts", () => {
  it("normalizes the minimal asset request with characterized defaults", () => {
    const input = createAssetBasedInput({
      assets: [asset(1)],
      schema_version: 1,
    }, {
      defaultAnalysis: analysis,
      defaultTemplate: template,
    });

    expect(input).toEqual({
      analysis,
      animation: { mode: "none" },
      assets: [asset(1)],
      bgm: { mode: "none", music: null, volume: 0 },
      execution: { runninghub_concurrency: 1 },
      intent: "",
      schema_version: 1,
      speech: {
        mode: "local",
        reference_audio: null,
        speed: 1.2,
        voice_id: "zh-CN-YunjianNeural",
      },
      target_duration_seconds: 30,
      template,
      template_params: null,
      title: "",
      video_fps: 30,
    });
    expect(Object.isFrozen(input)).toBe(true);
    expect(Object.isFrozen(input.assets)).toBe(true);
    expect(assetBasedInputSchema.parse(input)).toBe(input);
  });

  it("accepts bounded provider animation, speech, BGM, and safe parameters", () => {
    const input = createAssetBasedInput({
      analysis,
      animation: {
        mode: "provider",
        parameters: {
          duration: 5,
          use_narration_audio_as_driving_audio: true,
        },
        selection: {
          model_id: "wan2.2-i2v-plus",
          provider_id: "dashscope",
        },
      },
      assets: [asset(1), asset(2, "video")],
      bgm: { mode: "truncate", music: resource(3), volume: 0.35 },
      execution: { runninghub_concurrency: 8 },
      intent: "Introduce the collection",
      schema_version: 1,
      speech: {
        mode: "workflow",
        reference_audio: resource(4),
        selection: {
          model_id: "voice-clone",
          provider_id: "runninghub",
          workflow_id: "runninghub/voice-clone.json",
        },
        speed: 0.5,
        voice_id: "custom",
      },
      target_duration_seconds: 120,
      template,
      template_params: { accent: "#ff6644", title_visible: false },
      title: "Collection",
      video_fps: 30,
    }, { defaultAnalysis: analysis, defaultTemplate: template });

    expect(assetBasedInputSchema.parse(input)).toEqual(input);
    expect(input.animation).toMatchObject({
      mode: "provider",
      parameters: { duration: 5 },
    });
  });

  it("rejects non-canonical output frame rates before provider work", () => {
    expect(() => assetBasedDraftInputSchema.parse({
      assets: [asset(1)],
      schema_version: 1,
      video_fps: 60,
    })).toThrow();
  });

  it("rejects empty or oversized lists, ambiguous names, duplicate resources, and raw paths", () => {
    const valid = {
      assets: [asset(1)],
      schema_version: 1 as const,
    };
    const invalid = [
      { ...valid, assets: [] },
      { ...valid, assets: Array.from({ length: 17 }, (_, index) => asset(index + 1)) },
      { ...valid, assets: [{ ...asset(1), display_name: "../cover.png" }] },
      { ...valid, assets: [{ ...asset(1), display_name: "folder/cover.png" }] },
      { ...valid, assets: [asset(1), { ...asset(2), display_name: "1.PNG" }] },
      { ...valid, assets: [asset(1), { ...asset(2), resource: resource(1) }] },
      { ...valid, output_path: "/tmp/final.mp4" },
    ];

    for (const value of invalid) {
      expect(() => assetBasedDraftInputSchema.parse(value)).toThrow();
    }
  });

  it("requires every optional media resource to share the asset task", () => {
    const foreign = resource(9, "task_foreign");
    const base = createAssetBasedInput({
      assets: [asset(1)],
      schema_version: 1,
    }, { defaultAnalysis: analysis, defaultTemplate: template });

    for (const value of [
      { ...base, assets: [asset(1), { ...asset(2), resource: foreign }] },
      { ...base, bgm: { mode: "loop", music: foreign, volume: 0.2 } },
      { ...base, speech: { ...base.speech, reference_audio: foreign } },
    ]) {
      expect(() => assetBasedInputSchema.parse(value)).toThrow();
    }
  });

  it("copies and deeply freezes normalized input while rejecting unsafe provider parameters", () => {
    const draft = {
      animation: {
        mode: "provider" as const,
        parameters: { strength: 0.75 },
        selection: { model_id: "wan-i2v", provider_id: "dashscope" },
      },
      assets: [{ ...asset(1), resource: { ...resource(1) } }],
      schema_version: 1 as const,
      title: "Original",
    };
    const input = createAssetBasedInput(draft, {
      defaultAnalysis: analysis,
      defaultTemplate: template,
    });
    draft.title = "Mutated";
    draft.assets[0]!.display_name = "9.png";
    draft.animation.parameters.strength = 0.1;

    expect(input.title).toBe("Original");
    expect(input.assets[0]?.display_name).toBe("1.png");
    expect(input.animation).toMatchObject({ parameters: { strength: 0.75 } });
    expect(Object.isFrozen(input)).toBe(true);
    expect(Object.isFrozen(input.assets)).toBe(true);
    expect(Object.isFrozen(input.assets[0])).toBe(true);
    expect(Object.isFrozen(input.assets[0]?.resource)).toBe(true);
    expect(Object.isFrozen(input.animation)).toBe(true);

    expect(() => assetBasedDraftInputSchema.parse({
      ...draft,
      animation: {
        ...draft.animation,
        parameters: { api_key: "must-not-cross" },
      },
    })).toThrow();
  });
});

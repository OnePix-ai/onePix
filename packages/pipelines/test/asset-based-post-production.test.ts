import { describe, expect, it } from "vitest";

import { createAssetBasedInput, type Clock } from "@onepix/application";
import {
  artifactRefSchema,
  resourceRefSchema,
  storyboardSchema,
  templateBundleRefSchema,
} from "@onepix/domain";
import type { NormalizedProbe } from "@onepix/media";

import {
  assetBasedContextSchema,
  createAssetBasedDefinition,
  finalizeAssetBased,
  postProduceAssetBased,
  type AssetBasedFinalizationServices,
  type AssetBasedPostProductionServices,
  type AssetBasedPlanningRuntime,
} from "../src/index.js";

const taskId = "task_asset_post";
const clock: Clock = { now: () => new Date("2026-08-03T12:13:14.000Z") };
const runtime: AssetBasedPlanningRuntime = { clock, taskId };
const signal = new AbortController().signal;
const template = templateBundleRefSchema.parse({
  digest: "a".repeat(64),
  id: "onepix.1080x1920.asset-default",
  version: "1.0.0",
});
const ANALYSIS_SELECTION = {
  model_id: "qwen-vl-max",
  profile_id: "provider_profile_01j00000000000000000000001",
  provider_id: "dashscope",
} as const;
const TEXT_SELECTION = {
  model_id: "qwen-max",
  profile_id: "provider_profile_01j00000000000000000000002",
  provider_id: "dashscope",
} as const;
const SPEECH_SELECTION = {
  model_id: "speech-model",
  profile_id: "provider_profile_01j00000000000000000000003",
  provider_id: "fixture",
} as const;
const resource = resourceRefSchema.parse({
  digest: "b".repeat(64),
  id: "res_00000000000000000000000001",
  schema_version: 1,
  task_id: taskId,
});

function artifact(id: string, kind: "audio" | "image" | "video", digest: string) {
  return artifactRefSchema.parse({
    digest: digest.repeat(64),
    id,
    kind,
    schema_version: 1,
    task_id: taskId,
  });
}

function videoProbe(duration = 1): NormalizedProbe {
  return {
    format: { duration, format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
    streams: [
      { channels: 1, codec_name: "aac", codec_type: "audio", sample_rate: 48_000 },
      {
        codec_name: "h264",
        codec_type: "video",
        height: 360,
        pixel_format: "yuv420p",
        r_frame_rate: "30/1",
        width: 640,
      },
    ],
  };
}

const speechArtifact = artifact("art_00000000000000000000000001", "audio", "1");
const imageArtifact = artifact("art_000000000000000000000000ma", "image", "2");
const segmentArtifact = artifact("art_000000000000000000000000sg", "video", "3");

function producedContext() {
  const input = createAssetBasedInput({
    analysis_selection: ANALYSIS_SELECTION,
    assets: [{ display_name: "cover.png", kind: "image", resource }],
    intent: "Introduce the collection",
    schema_version: 2,
    speech: { mode: "direct", selection: SPEECH_SELECTION },
    text_selection: TEXT_SELECTION,
    title: "Collection",
  }, {
    defaultTemplate: template,
  });
  return assetBasedContextSchema.parse({
    analyzed_assets: [{ ...input.assets[0], description: "A bright cover" }],
    final_probe: null,
    final_video: null,
    input,
    inventory: [
      { artifact: speechArtifact, frame_index: 0, operation: "speech", path: "speech/one.mp3", size_bytes: 10 },
      { artifact: imageArtifact, frame_index: 0, operation: "materialized", path: "media/cover.png", size_bytes: 20 },
      { artifact: segmentArtifact, frame_index: 0, operation: "segment", path: "media/segment.mp4", size_bytes: 30 },
    ],
    progress: { completed_work: 6, total_work: 8 },
    provider_snapshot: null,
    scenes: [{
      asset: input.assets[0],
      duration_seconds: 5,
      narrations: ["First."],
      scene_number: 1,
    }],
    schema_version: 1,
    script: [{
      asset_reference: resource.id,
      duration_seconds: 5,
      narrations: ["First."],
      scene_number: 1,
    }],
    storyboard: storyboardSchema.parse({
      completed_at: null,
      config: {
        api_video_params: null,
        frame_template: "onepix.1080x1920.asset-default",
        media_height: 1920,
        media_width: 1080,
        media_workflow: null,
        n_storyboard: 1,
        ref_audio: null,
        task_id: taskId,
        template_params: null,
        tts_inference_mode: "local",
        tts_speed: 1.2,
        tts_workflow: null,
        video_fps: 30,
        voice_id: "zh-CN-YunjianNeural",
      },
      created_at: "2026-08-03T10:11:12.000Z",
      frames: [{
        audio_path: "speech/one.mp3",
        duration: 1,
        image_path: "media/cover.png",
        index: 0,
        media_type: "image",
        narration: "First.",
        video_segment_path: "media/segment.mp4",
      }],
      title: "Collection",
      total_duration: 1,
    }),
    tail_frame: null,
    task_id: taskId,
    template: {
      bundle: template,
      canvas: { height: 1920, width: 1080 },
      compatible_resource_fields: [],
      default_parameters: { brand: "onePix" },
      frame_template: "onepix.1080x1920.asset-default",
    },
    title: "Collection",
    warnings: [],
    workspace_path: `workspaces/${taskId}`,
  });
}

function postFixture() {
  const calls = { concat: [] as unknown[], mix: [] as unknown[], probe: [] as unknown[] };
  const concatArtifact = artifact("art_000000000000000000000000cn", "video", "c");
  const finalArtifact = artifact("art_000000000000000000000000fn", "video", "f");
  const services: AssetBasedPostProductionServices = {
    media: {
      async concat(job) {
        calls.concat.push(job);
        return { artifact: concatArtifact, path: `media/${concatArtifact.id}.mp4`, probe: videoProbe(), size: 40 };
      },
      async mixBgm(job) {
        calls.mix.push(job);
        return { artifact: finalArtifact, path: `media/${finalArtifact.id}.mp4`, probe: videoProbe(), size: 50 };
      },
      async probe(value) {
        calls.probe.push(value);
        return videoProbe();
      },
    },
  };
  return { calls, finalArtifact, services };
}

describe("AssetBased post-production and definition", () => {
  it("reprobes segments, concatenates, applies disabled BGM, and verifies final output", async () => {
    const fixture = postFixture();
    const context = await postProduceAssetBased(
      producedContext(),
      fixture.services,
      signal,
      runtime,
    );

    expect(fixture.calls.probe).toEqual([segmentArtifact, fixture.finalArtifact]);
    expect(fixture.calls.concat).toHaveLength(1);
    expect(fixture.calls.mix).toHaveLength(1);
    expect(fixture.calls.mix[0]).toMatchObject({
      operation: "preserve_video_audio",
      video: { id: "art_000000000000000000000000cn" },
    });
    expect(context.final_video).toEqual(fixture.finalArtifact);
    expect(context.final_probe).toEqual(videoProbe());
    expect(context.inventory.slice(-2).map((item) => item.operation)).toEqual(["concat", "final"]);
    expect(context.storyboard).toMatchObject({
      completed_at: "2026-08-03T12:13:14.000Z",
      final_video_path: `media/${fixture.finalArtifact.id}.mp4`,
      total_duration: 1,
    });
    expect(context.progress).toEqual({ completed_work: 7, total_work: 8 });
  });

  it("turns persistence failures into deterministic warnings and builds final output", async () => {
    const post = postFixture();
    const postProduced = await postProduceAssetBased(
      producedContext(), post.services, signal, runtime,
    );
    const saved: unknown[] = [];
    const persistence: AssetBasedFinalizationServices = {
      persistence: {
        async saveMetadata(_taskId, value) {
          saved.push(value);
          throw new Error("disk path /private/history");
        },
        async saveStoryboard() {
          throw new Error("disk path /private/storyboard");
        },
      },
    };
    const finalized = await finalizeAssetBased(postProduced, persistence, signal, runtime);
    const output = await createAssetBasedDefinition().buildResult(finalized);

    expect(saved).toHaveLength(1);
    expect(finalized.warnings).toEqual([
      {
        code: "PERSISTENCE_WARNING",
        message: "Task metadata could not be saved",
        retryable: true,
        target: "metadata",
      },
      {
        code: "PERSISTENCE_WARNING",
        message: "Storyboard could not be saved",
        retryable: true,
        target: "storyboard",
      },
    ]);
    expect(finalized.progress).toEqual({ completed_work: 8, total_work: 8 });
    expect(output).toMatchObject({
      duration_seconds: 1,
      final_video: post.finalArtifact,
      frame_count: 1,
      pipeline: { id: "asset-based", version: "1.0.0" },
      schema_version: 1,
      size_bytes: 50,
      task_id: taskId,
      warnings: finalized.warnings,
    });
  });

  it("defines the exact frozen eight-stage identity and Provider-bound initial context", async () => {
    const trace = {
      provider_snapshot_id: `provider_snapshot_${"d".repeat(64)}` as const,
      provider_snapshot_sha256: "d".repeat(64),
    };
    const definition = createAssetBasedDefinition({ provider_snapshot: trace });
    const input = producedContext().input;
    const context = await definition.createContext(input, {
      emitProgress: async () => undefined,
      taskId,
    });

    expect({ id: definition.id, version: definition.version }).toEqual({
      id: "asset-based",
      version: "1.0.0",
    });
    expect(definition.steps.map((step) => step.id)).toEqual([
      "setup_environment",
      "determine_title",
      "generate_content",
      "plan_visuals",
      "initialize_storyboard",
      "produce_assets",
      "post_production",
      "finalize",
    ]);
    expect(context).toMatchObject({
      analyzed_assets: [],
      input,
      progress: { completed_work: 0, total_work: 8 },
      provider_snapshot: trace,
      task_id: taskId,
      template: null,
    });
    expect(Object.isFrozen(definition)).toBe(true);
    expect(Object.isFrozen(definition.steps)).toBe(true);
    expect(Object.isFrozen(context.provider_snapshot)).toBe(true);
  });
});

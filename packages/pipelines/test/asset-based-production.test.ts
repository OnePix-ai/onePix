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
  produceAssetBasedAssets,
  type AssetBasedProductionServices,
} from "../src/index.js";

const taskId = "task_asset_production";
const clock: Clock = { now: () => new Date("2026-08-03T10:11:12.000Z") };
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

function resource(index: number) {
  return resourceRefSchema.parse({
    digest: index.toString(16).padStart(64, "0"),
    id: `res_${index.toString(36).padStart(26, "0")}`,
    schema_version: 1,
    task_id: taskId,
  });
}

function artifact(
  id: string,
  kind: "audio" | "image" | "video",
  digestChar: string,
) {
  return artifactRefSchema.parse({
    digest: digestChar.repeat(64),
    id,
    kind,
    schema_version: 1,
    task_id: taskId,
  });
}

function audioProbe(duration: number): NormalizedProbe {
  return {
    format: { duration, format_name: "mp3" },
    streams: [{
      channels: 1,
      codec_name: "mp3",
      codec_type: "audio",
      sample_rate: 48_000,
    }],
  };
}

function videoProbe(duration: number): NormalizedProbe {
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

function initializedContext() {
  const input = createAssetBasedInput({
    analysis_selection: ANALYSIS_SELECTION,
    animation: {
      mode: "provider",
      parameters: {
        motion_strength: 0.5,
        use_narration_audio_as_driving_audio: true,
      },
      selection: {
        model_id: "wan-i2v",
        profile_id: "provider_profile_01j00000000000000000000004",
        provider_id: "dashscope",
      },
    },
    assets: [
      { display_name: "cover.png", kind: "image", resource: resource(1) },
      { display_name: "alternate.png", kind: "image", resource: resource(2) },
    ],
    intent: "Introduce the collection",
    schema_version: 2,
    speech: { mode: "direct", selection: SPEECH_SELECTION },
    text_selection: TEXT_SELECTION,
    title: "Collection",
  }, {
    defaultTemplate: template,
  });
  const scenes = [
    {
      asset: input.assets[0]!,
      duration_seconds: 5,
      narrations: ["First.", "Second."],
      scene_number: 1,
    },
    {
      asset: input.assets[0]!,
      duration_seconds: 5,
      narrations: ["Third."],
      scene_number: 2,
    },
  ];
  return assetBasedContextSchema.parse({
    analyzed_assets: [
      { ...input.assets[0], description: "A bright cover" },
      { ...input.assets[1], description: "A second cover" },
    ],
    final_probe: null,
    final_video: null,
    input,
    inventory: [],
    progress: { completed_work: 6, total_work: 9 },
    provider_snapshot: null,
    scenes,
    schema_version: 1,
    script: scenes.map((scene) => ({
      asset_reference: scene.asset.resource.id,
      duration_seconds: scene.duration_seconds,
      narrations: scene.narrations,
      scene_number: scene.scene_number,
    })),
    storyboard: storyboardSchema.parse({
      completed_at: null,
      config: {
        api_video_params: input.animation.mode === "provider" ? input.animation.parameters : null,
        frame_template: "onepix.1080x1920.asset-default",
        media_height: 1920,
        media_width: 1080,
        media_workflow: null,
        n_storyboard: 2,
        ref_audio: null,
        task_id: taskId,
        template_params: null,
        tts_inference_mode: "local",
        tts_speed: 1.2,
        tts_workflow: null,
        video_fps: 30,
        voice_id: "zh-CN-YunjianNeural",
      },
      created_at: clock.now().toISOString(),
      frames: scenes.map((scene, index) => ({
        index,
        media_type: "image",
        narration: scene.narrations.join(" "),
      })),
      title: "Collection",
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

function productionFixture(options: { readonly abortSpeech?: boolean; readonly foreignSpeech?: boolean } = {}) {
  const calls = {
    animate: [] as unknown[],
    compose: [] as unknown[],
    concatAudio: [] as unknown[],
    materialize: [] as unknown[],
    speech: [] as unknown[],
    tail: [] as unknown[],
  };
  let speechIndex = 0;
  let publishIndex = 0;
  const services: AssetBasedProductionServices = {
    assets: {
      async animate(request) {
        calls.animate.push(request);
        const published = {
          artifact: artifact(request.output.id, "video", (++publishIndex).toString(16)),
          path: `media/${request.output.id}.mp4` as const,
          probe: videoProbe(request.duration_seconds),
          size: 100,
        };
        return published;
      },
      async composeScene(request) {
        calls.compose.push(request);
        return {
          artifact: artifact(request.output.id, "video", (++publishIndex).toString(16)),
          path: `media/${request.output.id}.mp4` as const,
          probe: videoProbe(request.duration_ms / 1_000),
          size: 120,
        };
      },
      async extractTailFrame(request) {
        calls.tail.push(request);
        return {
          artifact: artifact(request.output.id, "image", (++publishIndex).toString(16)),
          path: `media/${request.output.id}.png` as const,
          size: 80,
        };
      },
      async materializeVisual(request) {
        calls.materialize.push(request);
        return {
          artifact: artifact(request.output.id, request.output.kind, (++publishIndex).toString(16)),
          path: `media/${request.output.id}.png` as const,
          probe: null,
          size: 90,
        };
      },
      async synthesizeSpeech(request, requestSignal) {
        calls.speech.push(request);
        if (options.abortSpeech) {
          (requestSignal as AbortSignal & { throwIfAborted?: () => void }).throwIfAborted?.();
          throw new DOMException("cancelled", "AbortError");
        }
        speechIndex += 1;
        const owner = options.foreignSpeech ? "task_foreign" : taskId;
        const speechArtifact = artifactRefSchema.parse({
          digest: speechIndex.toString(16).repeat(64),
          id: `art_${speechIndex.toString(36).padStart(26, "0")}`,
          kind: "audio",
          schema_version: 1,
          task_id: owner,
        });
        return {
          artifact: speechArtifact,
          path: `speech/${speechArtifact.id}.mp3` as const,
          probe: audioProbe([0.4, 0.6, 0.8][speechIndex - 1]!),
          size: 40,
        };
      },
    },
    media: {
      async concatAudio(job) {
        calls.concatAudio.push(job);
        return {
          artifact: artifact(job.output.id, "audio", "c"),
          path: `media/${job.output.id}.mp3` as const,
          probe: audioProbe(1),
          size: 70,
        };
      },
    },
  };
  return { calls, services };
}

describe("AssetBased production", () => {
  it("produces ordered narration, animation, composition, and tail continuity", async () => {
    const fixture = productionFixture();
    const context = await produceAssetBasedAssets(
      initializedContext(),
      fixture.services,
      signal,
    );

    expect(fixture.calls.speech).toHaveLength(3);
    expect(fixture.calls.speech[0]).toMatchObject({
      format: "wav",
      selection: SPEECH_SELECTION,
      workflow_key: "frame.0.speech.0",
    });
    expect(fixture.calls.concatAudio).toHaveLength(1);
    expect(fixture.calls.materialize).toHaveLength(2);
    expect(fixture.calls.animate).toHaveLength(2);
    expect(fixture.calls.compose).toHaveLength(2);
    expect(fixture.calls.tail).toHaveLength(2);
    expect(fixture.calls.animate[0]).toMatchObject({
      driving_audio: { kind: "audio" },
      duration_seconds: 1,
      parameters: { motion_strength: 0.5 },
      reference: { kind: "image" },
    });
    expect(fixture.calls.animate[1]).toMatchObject({
      reference: { id: "art_000000000000000000000000tl", kind: "image" },
    });
    expect(context.storyboard?.frames).toMatchObject([
      {
        audio_path: "media/art_000000000000000000000000ac.mp3",
        duration: 1,
        media_type: "video",
        video_path: "media/art_000000000000000000000000av.mp4",
        video_segment_path: "media/art_000000000000000000000000sg.mp4",
      },
      {
        audio_path: "speech/art_00000000000000000000000003.mp3",
        duration: 0.8,
        media_type: "video",
        video_path: "media/art_000000000000000000000001av.mp4",
        video_segment_path: "media/art_000000000000000000000001sg.mp4",
      },
    ]);
    expect(context.storyboard?.total_duration).toBeCloseTo(1.8);
    expect(context.tail_frame?.id).toBe("art_000000000000000000000001tl");
    expect(context.progress).toEqual({ completed_work: 7, total_work: 9 });
    expect(context.inventory.map((item) => item.operation)).toEqual([
      "speech", "speech", "speech_concat", "materialized", "animated", "segment", "tail",
      "speech", "materialized", "animated", "segment", "tail",
    ]);
    expect(Object.isFrozen(context)).toBe(true);
  });

  it("propagates cancellation and rejects cross-task published artifacts", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(produceAssetBasedAssets(
      initializedContext(),
      productionFixture().services,
      controller.signal,
    )).rejects.toEqual({
      code: "TASK_CANCELLED",
      message: "Pipeline execution cancelled",
      retryable: false,
    });

    await expect(produceAssetBasedAssets(
      initializedContext(),
      productionFixture({ foreignSpeech: true }).services,
      signal,
    )).rejects.toEqual({
      code: "WORKFLOW_FAILED",
      message: "AssetBased production failed",
      retryable: false,
    });
  });
});

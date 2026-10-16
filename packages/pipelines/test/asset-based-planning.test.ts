import { describe, expect, it } from "vitest";

import { createAssetBasedInput, type Clock } from "@onepix/application";
import { onePixErrorRecordSchema, resourceRefSchema, templateBundleRefSchema } from "@onepix/domain";

import {
  assetBasedContextSchema,
  generateAssetBasedContent,
  initializeAssetBasedStoryboard,
  planAssetBasedVisuals,
  type AssetBasedContentServices,
  type AssetBasedContextV1,
  type AssetBasedPlanningRuntime,
} from "../src/index.js";

const taskId = "task_asset_planning";
const fixedClock: Clock = {
  now: () => new Date("2026-08-03T08:09:10.000Z"),
};
const runtime: AssetBasedPlanningRuntime = { clock: fixedClock, taskId };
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

function titledContext(): AssetBasedContextV1 {
  const input = createAssetBasedInput({
    analysis_selection: ANALYSIS_SELECTION,
    animation: {
      mode: "provider",
      parameters: { motion_strength: 0.5 },
      selection: {
        model_id: "wan-i2v",
        profile_id: "provider_profile_01j00000000000000000000004",
        provider_id: "dashscope",
      },
    },
    assets: [
      { display_name: "cover.png", kind: "image", resource: resource(1) },
      { display_name: "clip.mp4", kind: "video", resource: resource(2) },
    ],
    intent: "Introduce the collection",
    schema_version: 2,
    speech: { mode: "direct", selection: SPEECH_SELECTION },
    text_selection: TEXT_SELECTION,
    title: "Collection",
  }, {
    defaultTemplate: template,
  });
  return assetBasedContextSchema.parse({
    analyzed_assets: [
      { ...input.assets[0], description: "A bright cover on a clean desk" },
      { ...input.assets[1], description: "A short rotating product clip" },
    ],
    final_probe: null,
    final_video: null,
    input,
    inventory: [],
    progress: { completed_work: 3, total_work: 9 },
    provider_snapshot: null,
    scenes: [],
    schema_version: 1,
    script: [],
    storyboard: null,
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

function services(result: unknown) {
  const calls: unknown[] = [];
  const value: AssetBasedContentServices = {
    content: {
      async script(request) {
        calls.push(request);
        return result;
      },
    },
  };
  return { calls, services: value };
}

async function scriptedContext(result: unknown) {
  const content = services(result);
  const context = await generateAssetBasedContent(
    titledContext(),
    content.services,
    signal,
  );
  return { ...content, context };
}

describe("AssetBased content and visual planning", () => {
  it("owns, freezes, and reuses schema-validated contexts", () => {
    const context = titledContext();

    expect(Object.isFrozen(context)).toBe(true);
    expect(Object.isFrozen(context.input)).toBe(true);
    expect(assetBasedContextSchema.parse(context)).toBe(context);
  });

  it("requests a strict script using opaque identities and normalizes Python-compatible output", async () => {
    const result = {
      scenes: [
        {
          asset_path: resource(1).id,
          duration: 5,
          narrations: ["First narration.", "Second narration."],
          scene_number: 1,
        },
        {
          asset_path: "clip.mp4",
          duration: 7,
          narrations: ["Third narration."],
          scene_number: 2,
        },
      ],
    };
    const value = await scriptedContext(result);

    expect(value.calls).toEqual([{
      assets: [
        {
          asset_id: resource(1).id,
          description: "A bright cover on a clean desk",
          display_name: "cover.png",
          kind: "image",
        },
        {
          asset_id: resource(2).id,
          description: "A short rotating product clip",
          display_name: "clip.mp4",
          kind: "video",
        },
      ],
      intent: "Introduce the collection",
      target_duration_seconds: 30,
      task_id: taskId,
      text_selection: TEXT_SELECTION,
      title: "Collection",
    }]);
    expect(value.context.script).toEqual([
      {
        asset_reference: resource(1).id,
        duration_seconds: 5,
        narrations: ["First narration.", "Second narration."],
        scene_number: 1,
      },
      {
        asset_reference: "clip.mp4",
        duration_seconds: 7,
        narrations: ["Third narration."],
        scene_number: 2,
      },
    ]);
    expect(value.context.progress).toEqual({ completed_work: 4, total_work: 9 });
    expect(JSON.stringify(value.calls)).not.toMatch(/\/private|[A-Z]:\\/u);
    expect(Object.isFrozen(value.context)).toBe(true);
  });

  it.each([
    {},
    { scenes: [] },
    { scenes: [{ asset_path: "cover.png", duration: 5, narrations: [], scene_number: 1 }] },
    { scenes: [{ asset_path: "cover.png", duration: 0, narrations: ["x"], scene_number: 1 }] },
    { scenes: [{ asset_path: "cover.png", duration: 5, narrations: ["x"], scene_number: 2 }] },
    { scenes: [{ asset_path: "cover.png", duration: 5, narrations: ["x"], scene_number: 1, secret: "x" }] },
  ])("fails closed for malformed script output %#", async (result) => {
    const value = services(result);
    await expect(generateAssetBasedContent(
      titledContext(),
      value.services,
      signal,
    )).rejects.toEqual({
      code: "WORKFLOW_FAILED",
      message: "AssetBased script generation failed",
      retryable: false,
    });
  });

  it("matches exact identity and a unique display name", async () => {
    const value = await scriptedContext({
      scenes: [
        { asset_path: resource(2).id, duration: 4, narrations: ["Identity"], scene_number: 1 },
        { asset_path: "cover.png", duration: 5, narrations: ["Name"], scene_number: 2 },
      ],
    });
    const planned = await planAssetBasedVisuals(value.context);

    expect(planned.scenes.map((scene) => scene.asset.resource.id)).toEqual([
      resource(2).id,
      resource(1).id,
    ]);
    expect(planned.progress).toEqual({ completed_work: 5, total_work: 9 });
  });

  it("rejects an unavailable later-scene asset without changing the scripted context, then accepts a corrected reference", async () => {
    const value = await scriptedContext({
      scenes: [
        { asset_path: resource(2).id, duration: 4, narrations: ["Identity"], scene_number: 1 },
        { asset_path: "missing-private-file.png", duration: 5, narrations: ["Needs repair"], scene_number: 2 },
      ],
    });
    const before = JSON.stringify(value.context);
    const planning = planAssetBasedVisuals(value.context);
    await expect(planning).rejects.toMatchObject({
      code: "WORKFLOW_FAILED",
      message: expect.stringContaining("scene 2"),
      retryable: false,
    });
    const failure = await planning.catch(error => error);
    expect(onePixErrorRecordSchema.safeParse(failure).success).toBe(true);
    expect(JSON.stringify(failure)).not.toContain("missing-private-file.png");
    expect(JSON.stringify(value.context)).toBe(before);
    expect(value.context.scenes).toEqual([]);
    expect(value.context.progress.completed_work).toBe(4);

    const corrected = assetBasedContextSchema.parse({
      ...value.context,
      script: value.context.script.map(scene => scene.scene_number === 2
        ? { ...scene, asset_reference: resource(1).id }
        : scene),
    });
    const planned = await planAssetBasedVisuals(corrected);
    expect(planned.scenes.map(scene => scene.asset.resource.id)).toEqual([
      resource(2).id,
      resource(1).id,
    ]);
    expect(planned.scenes[0]).toMatchObject({ duration_seconds: 4, narrations: ["Identity"] });
    expect(planned.progress.completed_work).toBe(5);
  });

  it("does not reinterpret a missing opaque identity as another asset's display name", async () => {
    const value = await scriptedContext({ scenes: [
      { asset_path: resource(3).id, duration: 4, narrations: ["Missing identity"], scene_number: 1 },
    ] });
    const context = assetBasedContextSchema.parse({
      ...value.context,
      input: { ...value.context.input, assets: value.context.input.assets.map((asset, index) =>
        index === 0 ? { ...asset, display_name: resource(3).id } : asset) },
      analyzed_assets: value.context.analyzed_assets.map((asset, index) =>
        index === 0 ? { ...asset, display_name: resource(3).id } : asset),
    });
    await expect(planAssetBasedVisuals(context)).rejects.toMatchObject({
      code: "WORKFLOW_FAILED",
      message: expect.stringContaining("scene 1"),
      retryable: false,
    });
  });

  it("keeps exact identity precedence when a different asset uses that identity as its name", async () => {
    const value = await scriptedContext({ scenes: [
      { asset_path: resource(2).id, duration: 4, narrations: ["Exact"], scene_number: 1 },
    ] });
    const context = assetBasedContextSchema.parse({
      ...value.context,
      input: { ...value.context.input, assets: value.context.input.assets.map((asset, index) =>
        index === 0 ? { ...asset, display_name: resource(2).id } : asset) },
      analyzed_assets: value.context.analyzed_assets.map((asset, index) =>
        index === 0 ? { ...asset, display_name: resource(2).id } : asset),
    });
    const planned = await planAssetBasedVisuals(context);
    expect(planned.scenes[0]?.asset.resource.id).toBe(resource(2).id);
  });

  it("rejects ambiguous display names at the existing input boundary", () => {
    const context = titledContext();
    expect(() => assetBasedContextSchema.parse({
      ...context,
      input: { ...context.input, assets: context.input.assets.map(asset => ({ ...asset, display_name: "same.png" })) },
      analyzed_assets: context.analyzed_assets.map(asset => ({ ...asset, display_name: "same.png" })),
    })).toThrow();
  });

  it("creates deterministic image/video frames and opaque configuration", async () => {
    const value = await scriptedContext({
      scenes: [
        {
          asset_path: resource(1).id,
          duration: 5,
          narrations: ["First narration.", "Second narration."],
          scene_number: 1,
        },
        {
          asset_path: resource(2).id,
          duration: 7,
          narrations: ["Third narration."],
          scene_number: 2,
        },
      ],
    });
    const planned = await planAssetBasedVisuals(value.context);
    const initialized = await initializeAssetBasedStoryboard(planned, runtime);

    expect(initialized.storyboard).toMatchObject({
      completed_at: null,
      config: {
        api_video_params: { motion_strength: 0.5 },
        frame_template: "onepix.1080x1920.asset-default",
        media_height: 1920,
        media_width: 1080,
        media_workflow: null,
        n_storyboard: 2,
        ref_audio: null,
        task_id: taskId,
        template_params: null,
        tts_inference_mode: "direct",
        tts_speed: 1.2,
        tts_workflow: null,
        video_fps: 30,
        voice_id: "zh-CN-YunjianNeural",
      },
      created_at: "2026-08-03T08:09:10.000Z",
      final_video_path: null,
      title: "Collection",
      total_duration: 0,
    });
    expect(initialized.storyboard?.frames).toEqual([
      {
        audio_path: null,
        composed_image_path: null,
        created_at: "2026-08-03T08:09:10.000Z",
        duration: 0,
        image_path: null,
        image_prompt: null,
        index: 0,
        media_type: "image",
        narration: "First narration. Second narration.",
        video_path: null,
        video_segment_path: null,
      },
      {
        audio_path: null,
        composed_image_path: null,
        created_at: "2026-08-03T08:09:10.000Z",
        duration: 0,
        image_path: null,
        image_prompt: null,
        index: 1,
        media_type: "video",
        narration: "Third narration.",
        video_path: null,
        video_segment_path: null,
      },
    ]);
    expect(initialized.progress).toEqual({ completed_work: 6, total_work: 9 });
    expect(Object.isFrozen(initialized.storyboard)).toBe(true);
  });
});

it("marks authorized animation as new generation and passthrough footage as existing before style preflight",async()=>{
 const {context}=await scriptedContext({scenes:[{scene_number:1,asset_path:resource(1).id,narrations:["First"],duration:2},{scene_number:2,asset_path:resource(2).id,narrations:["Second"],duration:2}]});
 const {stylePlanInputFixture,stylePlanDigest}=await import("../../application/test/style-plan-fixture.js"),{buildResolvedStylePlan}=await import("@onepix/application");
 const calls:unknown[]=[];
 await planAssetBasedVisuals(context,{composition:{compose:async()=>{throw Error("unused");},resolveStylePlan:async (request:Parameters<NonNullable<import("../src/full-pipeline-composition.js").FullPipelineCompositionPort["resolveStylePlan"]>>[0])=>{calls.push(request.shots);return buildResolvedStylePlan({...stylePlanInputFixture(),task_id:taskId,shots:request.shots.map(shot=>({...shot}))},stylePlanDigest);}}} as unknown as import("../src/asset-based/services.js").AssetBasedServices,signal);
 expect(calls[0]).toMatchObject([{kind:"video",existing:false},{kind:"video",existing:true}]);
});

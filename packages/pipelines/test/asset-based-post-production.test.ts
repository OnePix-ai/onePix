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
      { channels: 2, codec_name: "aac", codec_type: "audio", sample_rate: 48_000 },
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

function producedContext() {
  const input = createAssetBasedInput({
    authoring: { schema_version: 1, narration: true, visual_kind: "image", output: { schema_version: 1, width: 640, height: 360, fps: { numerator: 30, denominator: 1 }, duration_frames: 30, duration_tolerance_frames: 0 } },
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
      { artifact: speechArtifact, frame_index: 0, operation: "speech", path: "speech/one.mp3", size_bytes: 10, probe: videoProbe() },
      { artifact: imageArtifact, frame_index: 0, operation: "materialized", path: "media/cover.png", size_bytes: 20 },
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
        media_height: 360,
        media_width: 640,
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
        video_segment_path: null,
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
    composition: { verifyPublication: async () => {}, compose: async () => ({ artifact: finalArtifact, path: `media/${finalArtifact.id}.mp4`, size: 50, probe: videoProbe(), owner_id: "asset_original", receipt_ref: resource, work_ref: resource }) },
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
  it("publishes the common final output with no legacy segment or mix effects", async () => {
    const fixture = postFixture();
    const context = await postProduceAssetBased(
      producedContext(),
      fixture.services,
      signal,
      runtime,
    );

    expect(fixture.calls.probe).toEqual([]);expect(fixture.calls.concat).toEqual([]);expect(fixture.calls.mix).toEqual([]);
    expect(context.final_video).toEqual(fixture.finalArtifact);
    expect(context.final_probe).toEqual(videoProbe());
    expect(context.inventory.slice(-1).map((item) => item.operation)).toEqual(["final"]);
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
      composition: post.services.composition!,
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

  it("defines the exact frozen nine-stage identity and Provider-bound initial context", async () => {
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
      "prepare_production",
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

it("routes the actual asset final step through common composition using selected material and independent voice", async () => {
  let work: import("@onepix/domain").VideoCreationDocumentV2 | undefined;
  const final = artifact("art_000000000000000000000000fn", "video", "f");
  const services: AssetBasedPostProductionServices = { media: { concat: async () => { throw Error("Obsolete concat"); }, mixBgm: async () => { throw Error("Obsolete mixBgm"); }, probe: async () => { throw Error("Common publication already verifies media"); } }, composition: { compose: async request => {
    work = request.document;
    return { artifact: final, path: `media/${final.id}.mp4`, size: 50, probe: videoProbe(), owner_id: "asset_original", receipt_ref: resource, work_ref: resource };
  } } };
  const result = await postProduceAssetBased(producedContext(), services, signal, runtime);
  expect(result.inventory.at(-1)?.artifact).toEqual(final);
  expect(result.inventory.some(item => item.operation === "concat")).toBe(false);
  expect(work?.artifacts.map(item => item.kind === "text" ? null : item.content)).toEqual([imageArtifact, speechArtifact]);
  expect(work?.brief.title).toBe("Collection"); expect(work?.audio_tracks[0]).toMatchObject({ role: "narration", locked: true });
});

it.each(["foreign final", "wrong path", "wrong receipt", "changed work", "wrong duration", "wrong canvas", "missing audio", "wrong progress", "missing source"])("rejects %s from a post-produced asset checkpoint", async defect => {
 const fixture=postFixture(),valid=await postProduceAssetBased(producedContext(),fixture.services,signal,runtime),changed=structuredClone(valid);
 if(defect==="foreign final")changed.final_video=artifactRefSchema.parse({...changed.final_video!,task_id:"task_other"});
 if(defect==="wrong path")changed.inventory.at(-1)!.path="media/forged.mp4";
 if(defect==="wrong receipt")changed.composition!.receipt_ref=resourceRefSchema.parse({...changed.composition!.receipt_ref,task_id:"task_other"});
 if(defect==="changed work")changed.composition!.document.brief.title="changed";
 if(defect==="wrong duration")changed.final_probe!.format.duration=9;
 if(defect==="wrong canvas")changed.final_probe!.streams=changed.final_probe!.streams.map(stream=>stream.codec_type==="video"?{...stream,width:1280}:stream);
 if(defect==="missing audio")changed.final_probe!.streams=changed.final_probe!.streams.filter(stream=>stream.codec_type!=="audio");
 if(defect==="wrong progress")changed.progress.completed_work=99;
 if(defect==="missing source")changed.inventory.splice(0,1);
 let writes=0;
 await expect(finalizeAssetBased(changed,{persistence:{saveMetadata:async()=>{writes++;},saveStoryboard:async()=>{writes++;}}},signal,runtime)).rejects.toMatchObject({code:"WORKFLOW_FAILED"});
 expect(writes).toBe(0);
});

it("verifies the original asset common receipt before persistence", async () => {
 const fixture=postFixture(),post=await postProduceAssetBased(producedContext(),fixture.services,signal,runtime);let writes=0,verified=0;
 const services={composition:{...fixture.services.composition!,verifyPublication:async()=>{verified++;throw Error("receipt_changed");}},persistence:{saveMetadata:async()=>{writes++;},saveStoryboard:async()=>{writes++;}}};
 await expect(finalizeAssetBased(post,services,signal,runtime)).rejects.toMatchObject({code:"WORKFLOW_FAILED"});expect(verified).toBe(1);expect(writes).toBe(0);
});
it("retains the native thumbnail identity through asset post-production and final verification",async()=>{
 const f=postFixture(),compose=f.services.composition!.compose,thumbnail={artifact:imageArtifact,path:"media/thumbnail.png",size:100,receipt_ref:resource};let checked=false;f.services.composition!.compose=async(...args)=>({...await compose(...args),thumbnail});const post=await postProduceAssetBased(producedContext(),f.services,signal,runtime);expect(post.composition?.thumbnail).toEqual(thumbnail);await finalizeAssetBased(post,{composition:{...f.services.composition!,verifyPublication:async request=>{expect(request.publication.thumbnail).toEqual(thumbnail);checked=true;}},persistence:{saveMetadata:async()=>{},saveStoryboard:async()=>{}}},signal,runtime);expect(checked).toBe(true);
});

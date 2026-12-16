import { describe, expect, it, vi } from "vitest";
import { standardAuthoredWork } from "../src/standard/authored-work.js";

import {
  createStandardInput,
  type PipelineStepRuntime,
} from "@onepix/application";
import {
  artifactRefSchema, resourceRefSchema,
  templateBundleRefSchema,
  type ArtifactRef,
} from "@onepix/domain";
import {
  type MediaJob,
  type NormalizedProbe,
} from "@onepix/media";

import {
  initializeStoryboard,
  planVisuals,
  produceAssets,
  standardContextSchema,
  type StandardCapabilityDescriptor,
  type StandardCapabilityResolveRequest,
  type StandardContextV1,
  type StandardServices,
} from "../src/index.js";

import { buildResolvedStylePlan } from "@onepix/application";
import { stylePlanInputFixture, stylePlanDigest } from "../../application/test/style-plan-fixture.js";
const taskId = "task_standard";

it("rejects dual-speaker-only video routes before ordinary Standard media generation", async () => {
  const h = createHarness();
  const generateVideo = vi.fn(h.services.assets.generateVideo);
  const synthesizeSpeech = vi.fn(h.services.assets.synthesizeSpeech);
  const context = await initializeStoryboard(contextFixture({ frameCount: 1, category: "video" }), {
    clock: h.services.clock, taskId,
  });
  const services = {
    ...h.services,
    capabilities: {
      resolve: async (request: StandardCapabilityResolveRequest) => request.media_kind === "audio"
        ? directSpeechDescriptor
        : { ...directVisualDescriptor("video"), input_roles: ["first_frame", "driving_audio_left", "driving_audio_right"] },
    },
    assets: { ...h.services.assets, generateVideo, synthesizeSpeech },
  } as StandardServices;
  await expect(produceAssets(context, services, new AbortController().signal, h.runtime))
    .rejects.toThrow("standard_dual_driving_requires_short_drama");
  expect(generateVideo).not.toHaveBeenCalled();
  expect(synthesizeSpeech).not.toHaveBeenCalled();
});

it("submits resolved art guidance in actual image requests and keeps local references intact",async()=>{
 const h=createHarness(),input=stylePlanInputFixture();input.task_id=taskId;input.shots[0]!.id="shot_0";
 const plan=buildResolvedStylePlan(input,stylePlanDigest),requests:Parameters<StandardServices["assets"]["generateImage"]>[0][]=[];
 const services={...h.services,content:{...h.services.content,visualPrompts:async()=>["visual ".repeat(31)+"0"]},composition:{...h.services.composition!,resolveStylePlan:async()=>plan,recordStyleExecution:async()=>resourceRefSchema.parse({schema_version:1,id:`res_${"r".repeat(26)}`,task_id:taskId,digest:"c".repeat(64)})},assets:{...h.services.assets,generateImage:async(request:Parameters<StandardServices["assets"]["generateImage"]>[0])=>{requests.push(request);return {artifact:artifact(20,"image"),path:"frames/0/visual.png" as const,size:200};}}};
 const context=contextFixture({frameCount:1});
 const planned=await planVisuals(context,services,new AbortController().signal);
 expect(planned.visual_prompts[0]).toContain("watercolor");
 const initialized=await initializeStoryboard(planned,{clock:h.services.clock,taskId});
 const produced=await produceAssets(initialized,services,new AbortController().signal,h.runtime);
 expect(produced.inventory.find(item=>item.operation==="visual")?.style_receipt).toMatchObject({digest:"c".repeat(64)});
 expect(requests[0]?.prompt).toContain("watercolor");
 expect(requests[0]?.prompt).toContain("soft side light");
 expect(requests[0]?.inputs).toEqual([]);
});

it("rejects a locked brand replacement before visual planning or media provider calls",async()=>{
 const {defaultStyleBrand}=await import("@onepix/domain"),h=createHarness(),raw=stylePlanInputFixture();raw.task_id=taskId;raw.shots[0]!.id="shot_0";
 const source=raw.sources[2]!;source.body={schema_version:2,style_type:"brand",description:"",spec:{...defaultStyleBrand,colors:{...defaultStyleBrand.colors,accent:"#123456"},locked:["colors"]}};
 const seal=(entry:typeof source)=>{const {digest:_,...ref}=entry.metadata.ref;entry.metadata.ref.digest=stylePlanDigest({metadata:{...entry.metadata,ref},body:entry.body});};seal(source);
 const preset=raw.sources[0]!;if(preset.body.schema_version!==2||preset.body.style_type!=="preset")throw Error("preset");preset.body.spec.art=null;preset.body.spec.brand={...source.metadata.ref,kind:"style"};seal(preset);raw.root=preset.metadata.ref;
 const content=vi.fn(h.services.content.visualPrompts),generate=vi.fn(h.services.assets.generateImage);
 const services={...h.services,composition:{...h.services.composition!,resolveStylePlan:async()=>buildResolvedStylePlan({...raw,selection:{schema_version:1,preset:{...preset.metadata.ref,kind:"style"},components:{brand:null}}},stylePlanDigest)},content:{...h.services.content,visualPrompts:content},assets:{...h.services.assets,generateImage:generate}};
 await expect(planVisuals(contextFixture({frameCount:1}),services,new AbortController().signal)).rejects.toThrow(/locked/u);expect(content).not.toHaveBeenCalled();expect(generate).not.toHaveBeenCalled();
});

it("produces mixed original visuals on an authored clock without speech or legacy segments", async () => {
  const harness = createHarness();
  const context = contextFixture();
  const authored = standardContextSchema.parse({ ...context, input: { ...context.input, speech: null, authoring: {
    schema_version: 1, narration: false, visual_kind: "image",
    output: { schema_version: 1, width: 640, height: 360, fps: { numerator: 24000, denominator: 1001 }, duration_frames: 90, duration_tolerance_frames: 0 },
    shots: [
      { id: "opening", visual_kind: "image", duration_frames: 30, selection: directVisualDescriptor("image").selection },
      { id: "movement", visual_kind: "video", duration_frames: 60, source_in_frame: 3, source_audio: { gain: 0, locked: true }, selection: directVisualDescriptor("video").selection },
    ],
  } } });
  const promptKinds: string[] = [];
  const planned = await planVisuals(authored, { ...harness.services, content: { ...harness.services.content, visualPrompts: async request => {
    promptKinds.push(request.category);
    return request.narrations.map(text => `${"visual ".repeat(30)}${text.split(" ").at(-1)}`);
  } } }, new AbortController().signal);
  expect(promptKinds).toEqual(["image", "video"]);
  const initialized = await initializeStoryboard(planned, { clock: { now: () => new Date("2026-07-26T09:10:11.000Z") }, taskId });
  expect(initialized.storyboard?.frames.map(frame => frame.media_type)).toEqual(["image", "video"]);
  const forbidden = async () => { throw Error("Old speech/template/segment path invoked"); };
  const produced = await produceAssets(initialized, {
    ...harness.services,
    assets: { ...harness.services.assets, synthesizeSpeech: forbidden, render: forbidden },
    media: { ...harness.services.media, segment: forbidden },
  }, new AbortController().signal, harness.runtime);
  expect(produced.inventory.map(item => [item.operation, item.artifact.kind])).toEqual([["visual", "image"], ["visual", "video"]]);
  expect(produced.storyboard?.frames.map(frame => [frame.duration, frame.audio_path, frame.video_segment_path])).toEqual([[1.25125, null, null], [2.5025, null, null]]);
  const work = standardAuthoredWork(produced);
  expect(work.brief.output).toEqual(authored.input.authoring?.output);
  expect(work.shots.map(shot => [shot.id, shot.duration_frames])).toEqual([["opening", 30], ["movement", 60]]);
  expect(work.timeline.clips[1]).toMatchObject({ start_frame: 30, duration_frames: 60, source_in_frame: 3 });
  expect(work.audio_tracks).toEqual([{ id: "source_movement", role: "source", locked: true, clips: [{ id: "source_clip_movement", artifact: { id: "visual_1", revision: 0 }, start_frame: 30, duration_frames: 60, source_in_frame: 3, gain: 0 }] }]);
});
it.each([1, 2])("routes original local shots through admitted materialization without provider resolution (%i shots)", async count => {
  const harness = createHarness(), source = resourceRefSchema.parse({ schema_version: 1, id: `res_${"a".repeat(26)}`, task_id: taskId, digest: "a".repeat(64) });
  const context = standardContextSchema.parse({ ...contextFixture({ frameCount: count }), input: { ...contextFixture({ frameCount: count }).input, speech: null, visual: { mode: "none", min_prompt_words: 30, max_prompt_words: 60 }, authoring: { schema_version: 1, narration: false, visual_kind: "image", shots: Array.from({ length: count }, (_, i) => ({ id: `local_${i}`, visual_kind: "image", source })) } } });
  const initialized = await initializeStoryboard(context, { clock: harness.services.clock, taskId });
  const materialize = vi.fn(async () => ({ artifact: artifactRefSchema.parse({ schema_version: 1, id: `art_${"b".repeat(26)}`, task_id: taskId, kind: "image", digest: source.digest }), path: "assets/local.png" as const, size: 99, probe: null, source_receipt: source }));
  const produced = await produceAssets(initialized, { ...harness.services, capabilities: { resolve: async () => { throw Error("unused_provider"); } }, composition: { compose: async () => { throw Error("not_this_stage"); }, materialize } }, new AbortController().signal, harness.runtime);
  expect(materialize).toHaveBeenCalledTimes(count); expect(materialize.mock.calls[0]).toBeDefined();
  expect(produced.inventory[0]).toMatchObject({ operation: "visual", source_receipt: source });
  const work = standardAuthoredWork(produced); expect(work.artifacts).toHaveLength(1); expect(work.shots).toHaveLength(count);
});
it("passes the exact logical work source into the real standard producer materialize port without resolving a generation provider",async()=>{
 const harness=createHarness(),base=contextFixture({frameCount:1}),original={id:"original_adopted",revision:3};
 const input={...base.input,speech:null,visual:{mode:"none",min_prompt_words:30,max_prompt_words:60},authoring:{schema_version:1,narration:false,visual_kind:"image",shots:[{id:"kept_shot",visual_kind:"image",source_work:original}]}};
 const context=standardContextSchema.parse({...base,input}),before=structuredClone(context.input);
 const planned=await planVisuals(context,{...harness.services,content:{...harness.services.content,visualPrompts:async()=>{throw Error("source_must_not_request_visual_prompt");}}},new AbortController().signal);
 const initialized=await initializeStoryboard(planned,{clock:harness.services.clock,taskId});
 const ref=resourceRefSchema.parse({schema_version:1,id:`res_${"a".repeat(26)}`,task_id:taskId,digest:"a".repeat(64)}),calls:unknown[]=[];
 const produced=await produceAssets(initialized,{...harness.services,capabilities:{resolve:async()=>{throw Error("source_must_not_generate");}},composition:{compose:async()=>{throw Error("unused");},materialize:async request=>{calls.push(request);return {artifact:artifactRefSchema.parse({schema_version:1,id:`art_${"b".repeat(26)}`,task_id:taskId,kind:"image",digest:ref.digest}),path:"assets/copied.png",size:100,probe:null,source_receipt:ref};}}},new AbortController().signal,harness.runtime);
 expect(calls).toEqual([expect.objectContaining({kind:"image",source:{kind:"creation-work",original,target:{role:"visual",shot_id:"kept_shot"}}})]);expect(produced.input).toEqual(before);expect(standardAuthoredWork(produced).shots[0]!.id).toBe("kept_shot");
});
const otherTaskId = "task_other";

it("retains measured narration as an independent shorter track on five second shots", async () => {
  const harness = createHarness();
  const context = await initializeStoryboard(contextFixture(), { clock: harness.services.clock, taskId });
  const produced = await produceAssets(context, harness.services, new AbortController().signal, harness.runtime);
  const work = standardAuthoredWork(produced);
  expect(work.shots.map(shot => shot.duration_frames)).toEqual([150, 150]);
  expect(work.audio_tracks[0]?.clips.map(clip => [clip.start_frame, clip.duration_frames])).toEqual([[0, 30], [150, 60]]);
  expect(produced.inventory.filter(item => item.operation === "speech").map(item => item.probe?.format.duration)).toEqual([1, 2]);
  expect(harness.segmentJobs).toEqual([]);
  expect(harness.renders).toEqual([]);
});
const planningStateFailure = {
  code: "WORKFLOW_FAILED",
  message: "Standard planning state is invalid",
  retryable: false,
} as const;
const template = templateBundleRefSchema.parse({
  digest: "a".repeat(64),
  id: "onepix.1080x1920.image-default",
  version: "1.0.0",
});
const profileId = "provider_profile_01j00000000000000000000000";
const textSelection = {
  model_id: "text-reviewed",
  profile_id: profileId,
  provider_id: "provider",
} as const;
const speechSelection = {
  model_id: "audio-reviewed",
  profile_id: profileId,
  provider_id: "onepix-local",
} as const;

const audioProbe = (duration: number): NormalizedProbe => ({
  format: { duration, format_name: "wav" },
  streams: [{
    channels: 1,
    codec_name: "pcm_s16le",
    codec_type: "audio",
    sample_rate: 48_000,
  }],
});

const segmentProbe = (duration: number): NormalizedProbe => ({
  format: { duration, format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
  streams: [
    {
      channels: 1,
      codec_name: "aac",
      codec_type: "audio",
      sample_rate: 48_000,
    },
    {
      codec_name: "h264",
      codec_type: "video",
      height: 1920,
      pixel_format: "yuv420p",
      r_frame_rate: "30/1",
      width: 1080,
    },
  ],
});

function artifact(
  sequence: number,
  kind: "audio" | "image" | "video",
  owner = taskId,
): ArtifactRef {
  return artifactRefSchema.parse({
    digest: sequence.toString(16).padStart(64, "0"),
    id: `art_${sequence.toString(36).padStart(26, "0")}`,
    kind,
    schema_version: 1,
    task_id: owner,
  });
}

const directSpeechDescriptor: StandardCapabilityDescriptor = {
  adapter: { id: "onepix-local", version: "1.0.0" },
  execution: "direct",
  media_kind: "audio",
  registry_identity: null,
  runninghub_eligible: false,
  selection: speechSelection,
  supports_cancel: false,
};

function directVisualDescriptor(
  category: "image" | "video",
): StandardCapabilityDescriptor {
  return {
    adapter: { id: "replicate", version: "1.0.0" },
    execution: "direct",
    media_kind: category,
    registry_identity: null,
    runninghub_eligible: false,
    selection: {
      model_id: `${category}-reviewed`,
      profile_id: profileId,
      provider_id: "replicate",
    },
    supports_cancel: false,
  };
}

function workflowDescriptor(
  mediaKind: "audio" | "image" | "video",
  adapter = "runninghub",
  supportsCancel = true,
): StandardCapabilityDescriptor {
  const workflowId = `workflow.${mediaKind}.reviewed`;
  return {
    adapter: { id: adapter, version: "1.0.0" },
    execution: "workflow",
    media_kind: mediaKind,
    registry_identity: workflowId,
    runninghub_eligible: adapter === "runninghub",
    selection: {
      model_id: `${mediaKind}-reviewed`,
      profile_id: profileId,
      provider_id: adapter,
      workflow_id: workflowId,
    },
    supports_cancel: supportsCancel,
  };
}

interface ContextOptions {
  readonly category?: "static" | "image" | "video";
  readonly concurrency?: number;
  readonly frameCount?: number;
  readonly speechWorkflow?: boolean;
  readonly speechWorkflowId?: boolean;
  readonly visualProvider?: string;
  readonly visualWorkflow?: boolean;
}

function contextFixture(options: ContextOptions = {}): StandardContextV1 {
  const category = options.category ?? "image";
  const frameCount = options.frameCount ?? 2;
  const speech = options.speechWorkflow
    ? {
      mode: "workflow" as const,
      selection: {
        model_id: "audio-reviewed",
        profile_id: profileId,
        provider_id: "runninghub",
        ...(options.speechWorkflowId === false
          ? {}
          : { workflow_id: "workflow.audio.reviewed" }),
      },
    }
    : { mode: "direct" as const, selection: speechSelection };
  const visual = category === "static"
    ? {
      max_prompt_words: 60,
      min_prompt_words: 30,
      model_id: "image-reviewed",
      profile_id: profileId,
      provider_id: "replicate",
    }
    : {
      max_prompt_words: 60,
      min_prompt_words: 30,
      model_id: `${category}-reviewed`,
      profile_id: profileId,
      provider_id: options.visualProvider ??
        (options.visualWorkflow ? "runninghub" : "replicate"),
      ...(options.visualWorkflow
        ? { workflow_id: `workflow.${category}.reviewed` }
        : {}),
    };
  const input = createStandardInput({
    authoring: { schema_version: 1, narration: true, visual_kind: category === "static" ? "graphic" : category },
    execution: { runninghub_concurrency: options.concurrency ?? 3 },
    mode: "fixed",
    schema_version: 2,
    speech,
    split_mode: "line",
    text: Array.from({ length: frameCount }, (_, index) => `Narration ${index}`).join("\n"),
    text_selection: textSelection,
    visual,
  }, { defaultTemplate: template });
  const descriptor = {
    bundle: template,
    canvas: { height: 1920, width: 1080 },
    category,
    compatible_resource_fields: category === "image" ? ["visual"] : [],
    default_parameters: { caption_color: "white" },
    frame_template: "template.1080x1920.default",
    media_workflow: category === "static" ? null : `workflow.${category}.default`,
    visual_prompt_prefix: "",
  };
  return standardContextSchema.parse({
    final_probe: null,
    final_video: null,
    input,
    inventory: [],
    narrations: Array.from({ length: frameCount }, (_, index) => `Narration ${index}`),
    progress: { completed_work: 0, total_work: 1 },
    provider_snapshot: null,
    schema_version: 1,
    storyboard: {
      config: {
        api_video_params: descriptor.default_parameters,
        frame_template: descriptor.frame_template,
        max_image_prompt_words: 60,
        max_narration_words: 0,
        media_height: 1920,
        media_width: 1080,
        media_workflow: descriptor.media_workflow,
        min_image_prompt_words: 30,
        min_narration_words: 0,
        n_storyboard: frameCount,
        ref_audio: null,
        task_id: taskId,
        template_params: null,
        tts_inference_mode: speech.mode,
        tts_speed: 1.2,
        tts_workflow: options.speechWorkflow && options.speechWorkflowId !== false
          ? "workflow.audio.reviewed"
          : null,
        video_fps: 30,
        voice_id: "zh-CN-YunjianNeural",
      },
      frames: Array.from({ length: frameCount }, (_, index) => ({
        audio_path: null,
        composed_image_path: null,
        created_at: "2026-07-26T09:10:11.000Z",
        duration: 0,
        image_path: null,
        image_prompt: category === "static" ? null : `Visual ${index}`,
        index,
        media_type: category === "static" ? null : category,
        narration: `Narration ${index}`,
        video_path: null,
        video_segment_path: null,
      })),
      title: "Task 6",
      total_duration: 0,
    },
    task_id: taskId,
    template: descriptor,
    template_category: category,
    title: "Task 6",
    visual_prompts: Array.from(
      { length: frameCount },
      (_, index) => category === "static" ? null : `Visual ${index}`,
    ),
    warnings: [],
    workspace_path: `workspaces/${taskId}`,
  });
}

function withFrameState(
  context: StandardContextV1,
  overrides: Readonly<Record<string, unknown>>,
): StandardContextV1 {
  const storyboard = context.storyboard!;
  return standardContextSchema.parse({
    ...context,
    storyboard: {
      ...storyboard,
      frames: [
        { ...storyboard.frames[0], ...overrides },
        ...storyboard.frames.slice(1),
      ],
    },
  });
}

function withFutureState(
  context: StandardContextV1,
  contextOverrides: Readonly<Record<string, unknown>>,
  storyboardOverrides: Readonly<Record<string, unknown>> = {},
): StandardContextV1 {
  return standardContextSchema.parse({
    ...context,
    ...contextOverrides,
    storyboard: {
      ...context.storyboard,
      ...storyboardOverrides,
    },
  });
}

function withConfigState(
  context: StandardContextV1,
  configOverrides: Readonly<Record<string, unknown>>,
  storyboardOverrides: Readonly<Record<string, unknown>> = {},
): StandardContextV1 {
  return standardContextSchema.parse({
    ...context,
    storyboard: {
      ...context.storyboard,
      ...storyboardOverrides,
      config: {
        ...context.storyboard!.config,
        ...configOverrides,
      },
    },
  });
}

function frameIndex(value: unknown): number {
  if (
    value === null ||
    typeof value !== "object" ||
    !("frame_index" in value) ||
    typeof value.frame_index !== "number"
  ) {
    throw new Error("Missing frame_index");
  }
  return value.frame_index;
}

interface HarnessOptions {
  readonly cancel?: StandardServices["assets"]["cancelWorkflow"];
  readonly collect?: StandardServices["assets"]["collectWorkflow"];
  readonly descriptor?: (
    request: StandardCapabilityResolveRequest,
  ) => StandardCapabilityDescriptor;
  readonly owner?: string;
  readonly register?: PipelineStepRuntime["registerExternalTaskRef"];
  readonly segmentResult?: (
    job: Extract<MediaJob, { readonly kind: "segment" }>,
    index: number,
  ) => unknown | Promise<unknown>;
  readonly speechStarted?: (index: number) => Promise<void>;
}

function createHarness(options: HarnessOptions = {}) {
  const operations: string[] = [];
  const progress: number[] = [];
  const registered = new Map<string, string>();
  const resolveRequests: StandardCapabilityResolveRequest[] = [];
  const submissions: Parameters<StandardServices["assets"]["submitWorkflow"]>[0][] = [];
  const collections: Parameters<StandardServices["assets"]["collectWorkflow"]>[0][] = [];
  const cancellations: Parameters<StandardServices["assets"]["cancelWorkflow"]>[0][] = [];
  const directVisualParameters: unknown[] = [];
  const renders: Parameters<StandardServices["assets"]["render"]>[0][] = [];
  const staticRenders: Parameters<StandardServices["assets"]["publishStatic"]>[0][] = [];
  const segmentJobs: Extract<MediaJob, { readonly kind: "segment" }>[] = [];
  const owner = options.owner ?? taskId;

  const services: StandardServices = {
    assets: {
      async publishGraphic(request) {
        const index = request.frame_index; operations.push(`graphic:${index}`);
        return { artifact: artifact(30 + index, "image", owner), path: `frames/${index}/composed.png`, size: 300 + index };
      },
      async cancelWorkflow(request, signal) {
        cancellations.push(request);
        operations.push(`cancel:${frameIndex(request.request.parameters)}`);
        await options.cancel?.(request, signal);
      },
      async collectWorkflow(request, signal) {
        collections.push(request);
        if (options.collect !== undefined) {
          return options.collect(request, signal);
        }
        const index = frameIndex(request.request.parameters);
        const operation = request.request.parameters.operation;
        operations.push(`${String(operation)}-collect:${index}`);
        if (operation === "speech") {
          return {
            artifact: artifact(10 + index, "audio", owner),
            path: `frames/${index}/speech.wav`,
            probe: audioProbe(1 + index),
            size: 100 + index,
          };
        }
        const kind = operation === "video" ? "video" : "image";
        return {
          artifact: artifact(20 + index, kind, owner),
          path: `frames/${index}/visual.${kind === "video" ? "mp4" : "png"}`,
          probe: kind === "video" ? segmentProbe(1 + index) : null,
          size: 200 + index,
        };
      },
      async generateImage(request) {
        directVisualParameters.push(request.parameters);
        const index = Number(request.prompt.split(" ").at(-1));
        operations.push(`visual:${index}`);
        return {
          artifact: artifact(20 + index, "image", owner),
          path: `frames/${index}/visual.png`,
          size: 200 + index,
        };
      },
      async generateVideo(request) {
        directVisualParameters.push(request.parameters);
        const index = Number(request.prompt.split(" ").at(-1));
        operations.push(`visual:${index}`);
        return {
          artifact: artifact(20 + index, "video", owner),
          path: `frames/${index}/visual.mp4`,
          probe: segmentProbe(1 + index),
          size: 200 + index,
        };
      },
      async publishStatic(request) {
        staticRenders.push(request);
        const index = frameIndex(request.parameters);
        operations.push(`render:${index}`);
        return {
          artifact: artifact(30 + index, "image", owner),
          image_summary: {
            has_alpha: false,
            height: 1920,
            sha256: (30 + index).toString(16).padStart(64, "0"),
            width: 1080,
          },
          path: `frames/${index}/composed.png`,
          size: 300 + index,
        };
      },
      async render(request) {
        renders.push(request);
        const index = frameIndex(request.parameters);
        operations.push(`render:${index}`);
        return {
          artifact: artifact(30 + index, "image", owner),
          image_summary: {
            has_alpha: false,
            height: 1920,
            sha256: (30 + index).toString(16).padStart(64, "0"),
            width: 1080,
          },
          path: `frames/${index}/composed.png`,
          size: 300 + index,
        };
      },
      async submitWorkflow(request) {
        submissions.push(request);
        const index = frameIndex(request.parameters);
        operations.push(`${String(request.parameters.operation)}-submit:${index}`);
        return {
          adapter: {
            id: request.selection.provider_id,
            version: "1.0.0",
          },
          external_task_ref: `job_${String(request.parameters.operation)}_${index}`,
          schema_version: 1,
          submitted_at: "2026-07-26T09:10:11.000Z",
        };
      },
      async synthesizeSpeech(request) {
        const index = Number.parseInt(request.correlation_id.slice("correlation_".length,-2),36);
        operations.push(`speech:${index}`);
        await options.speechStarted?.(index);
        return {
          artifact: artifact(10 + index, "audio", owner),
          path: `frames/${index}/speech.wav`,
          probe: audioProbe(1 + index),
          size: 100 + index,
        };
      },
    },
    capabilities: {
      async resolve(request) {
        resolveRequests.push(request);
        return options.descriptor?.(request) ??
          (request.media_kind === "audio"
            ? directSpeechDescriptor
            : directVisualDescriptor(request.media_kind));
      },
    },
    clock: { now: () => new Date("2026-07-26T09:10:11.000Z") },
    content: {
      narrations: async () => {
        throw new Error("Unexpected content call");
      },
      title: async () => {
        throw new Error("Unexpected content call");
      },
      visualPrompts: async () => {
        throw new Error("Unexpected content call");
      },
    },
    media: {
      concat: async () => {
        throw new Error("Unexpected post-production call");
      },
      mixBgm: async () => {
        throw new Error("Unexpected post-production call");
      },
      probe: async () => {
        throw new Error("Unexpected probe call");
      },
      async segment(job) {
        segmentJobs.push(job);
        const speechId = job.speech?.id;
        const index = speechId === undefined
          ? 0
          : Number.parseInt(speechId.slice(-2), 36) - 10;
        operations.push(`segment:${index}`);
        if (options.segmentResult !== undefined) {
          return await options.segmentResult(job, index) as Awaited<
            ReturnType<StandardServices["media"]["segment"]>
          >;
        }
        return {
          artifact: artifactRefSchema.parse({
            ...job.output,
            digest: (40 + index).toString(16).padStart(64, "0"),
          }),
          path: `frames/${index}/segment.mp4`,
          probe: segmentProbe(job.duration_ms / 1_000 + 0.1),
          size: 400 + index,
        };
      },
    },
    persistence: {
      saveMetadata: async () => undefined,
      saveStoryboard: async () => undefined,
    },
    templates: {
      describe: async () => {
        throw new Error("Unexpected template call");
      },
    },
    workspace: {
      prepare: async () => {
        throw new Error("Unexpected workspace call");
      },
    },
  };

  const runtime: PipelineStepRuntime = {
    emitProgress: async (value) => {
      progress.push(value);
    },
    externalTaskRef: (key) => registered.get(key),
    registerExternalTaskRef: async (key, value) => {
      operations.push(`register:${key}`);
      if (options.register !== undefined) {
        await options.register(key, value);
        return;
      }
      registered.set(key, value);
    },
    taskId,
  };

  return {
    cancellations,
    collections,
    directVisualParameters,
    operations,
    progress,
    registered,
    renders,
    resolveRequests,
    runtime,
    segmentJobs,
    services,
    staticRenders,
    submissions,
  };
}

function releaseGate(count: number) {
  const releases: Array<() => void> = [];
  let active = 0;
  let maxActive = 0;
  const started: number[] = [];
  return {
    get active() {
      return active;
    },
    get maxActive() {
      return maxActive;
    },
    release(index: number) {
      releases[index]?.();
    },
    started,
    async wait(index: number) {
      started.push(index);
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise<void>((resolve) => {
        releases[index] = resolve;
      });
      active -= 1;
    },
    count,
  };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("Timed out waiting for frame production");
}

function deferred() {
  let reject!: (reason?: unknown) => void;
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    reject = rejectPromise;
    resolve = resolvePromise;
  });
  return { promise, reject, resolve };
}

describe("Standard produce_assets", () => {
  it.each([false, true])("uses local graphics and keeps speech for visual:none without authoring (saved image placeholder: %s)", async saved => {
    const base = contextFixture({ category: "static", frameCount: 1 });
    const { authoring: _omitted, ...input } = base.input;
    const { services, runtime, resolveRequests } = createHarness();
    const context = standardContextSchema.parse({
      ...base,
      input: { ...input, visual: { mode: "none", min_prompt_words: 30, max_prompt_words: 60 } },
      storyboard: null,
    });
    const signal = new AbortController().signal;
    const planned = saved ? { ...context, visual_prompts: ["Unused image description"] }
      : await planVisuals(context, services, signal);
    const initialized = await initializeStoryboard(planned, {
      clock: { now: () => new Date("2026-07-26T09:10:11.000Z") }, taskId,
    });
    const checkpoint = saved ? { ...initialized, storyboard: { ...initialized.storyboard!,
      frames: initialized.storyboard!.frames.map(frame => ({ ...frame, media_type: "image" as const })),
    } } : initialized;
    const result = await produceAssets(checkpoint, services, signal, runtime);
    expect(resolveRequests.map(request => request.media_kind)).toEqual(["audio"]);
    expect(result.storyboard?.frames[0]).toMatchObject({
      media_type: null, image_prompt: null, audio_path: "frames/0/speech.wav",
      composed_image_path: "frames/0/composed.png",
    });
    expect(result.visual_prompts).toEqual([null]);
    if (saved) expect(checkpoint.storyboard?.frames[0]?.media_type).toBe("image");
  });

  it.each(["static", "image", "video"] as const)("retains work title for %s visuals without baking text or segments", async category => {
    const base=contextFixture({category,frameCount:1}),harness=createHarness();
    const context=await initializeStoryboard(standardContextSchema.parse({...base,storyboard:null,title:"赤壁赋"}),{clock:{now:()=>new Date("2026-07-26T09:10:11.000Z")},taskId});
    const result=await produceAssets(context,harness.services,new AbortController().signal,harness.runtime);
    expect(standardAuthoredWork(result).brief.title).toBe("赤壁赋");expect(harness.renders).toEqual([]);expect(harness.staticRenders).toEqual([]);expect(harness.segmentJobs).toEqual([]);
  });

  it("accepts the genuine initializeStoryboard handoff", async () => {
    const planned = contextFixture({ category: "static", frameCount: 1 });
    const initialized = await initializeStoryboard(
      standardContextSchema.parse({ ...planned, storyboard: null }),
      {
        clock: { now: () => new Date("2026-07-26T09:10:11.000Z") },
        taskId,
      },
    );
    const harness = createHarness();

    const result = await produceAssets(
      initialized,
      harness.services,
      new AbortController().signal,
      harness.runtime,
    );

    expect(initialized.storyboard?.frames[0]?.created_at).toBe(
      "2026-07-26T09:10:11.000Z",
    );
    expect(result.storyboard?.frames[0]).toMatchObject({
      audio_path: "frames/0/speech.wav",
      composed_image_path: "frames/0/composed.png",
      duration: 5,
      video_segment_path: null,
    });
    expect(result.progress).toEqual({ completed_work: 2, total_work: 2 });
  });

  it.each([
    ["audio path", { audio_path: "frames/0/already.wav" }],
    ["composed path", { composed_image_path: "frames/0/already.png" }],
    ["image path", { image_path: "frames/0/already.png" }],
    ["video path", { video_path: "frames/0/already.mp4" }],
    ["segment path", { video_segment_path: "frames/0/already.mp4" }],
    ["duration", { duration: 0.5 }],
    ["media type", { media_type: "video" }],
  ])("rejects initialized frames with dirty %s before capability use", async (_label, dirty) => {
    const harness = createHarness();
    const context = withFrameState(contextFixture({ frameCount: 1 }), dirty);

    await expect(produceAssets(
      context,
      harness.services,
      new AbortController().signal,
      harness.runtime,
    )).rejects.toEqual(planningStateFailure);
    expect(harness.resolveRequests).toEqual([]);
    expect(harness.operations).toEqual([]);
  });

  it.each([
    ["final video", { final_video: artifact(90, "video") }, {}],
    ["final probe", { final_probe: segmentProbe(1) }, {}],
    ["inventory", {
      inventory: [{
        artifact: artifact(91, "audio"),
        frame_index: 0,
        operation: "speech",
        path: "frames/0/already.wav",
        size_bytes: 1,
      }],
    }, {}],
    ["progress", { progress: { completed_work: 1, total_work: 1 } }, {}],
    ["warnings", {
      warnings: [{
        code: "PERSISTENCE_WARNING",
        message: "Storyboard could not be saved",
        retryable: true,
        target: "storyboard",
      }],
    }, {}],
    ["final path", {}, { final_video_path: "final/already.mp4" }],
    ["completion time", {}, { completed_at: "2026-07-26T09:10:11.000Z" }],
    ["total duration", {}, { total_duration: 1 }],
    ["content metadata", {}, {
      content_metadata: {
        author: null,
        cover_url: null,
        genre: null,
        publication_year: null,
        subtitle: null,
        summary: null,
        title: "Already final",
      },
    }],
    ["storyboard creation time", {}, { created_at: "2026-07-26T09:10:11.000Z" }],
  ] as const)(
    "rejects future or partial initialized state with %s",
    async (_label, contextOverrides, storyboardOverrides) => {
      const harness = createHarness();
      const context = withFutureState(
        contextFixture({ category: "static", frameCount: 1 }),
        contextOverrides,
        storyboardOverrides,
      );

      await expect(produceAssets(
        context,
        harness.services,
        new AbortController().signal,
        harness.runtime,
      )).rejects.toEqual(planningStateFailure);
      expect(harness.resolveRequests).toEqual([]);
      expect(harness.operations).toEqual([]);
    },
  );

  it("rejects Storyboard config, template, and input mismatches before capability use", async () => {
    const base = contextFixture({ frameCount: 1 });
    const configMismatches = [
      { task_id: otherTaskId },
      { frame_template: "template.other" },
      { media_width: 720 },
      { media_height: 1280 },
      { media_workflow: "workflow.image.other" },
      { max_image_prompt_words: 59 },
      { min_image_prompt_words: 29 },
      { max_narration_words: 1 },
      { min_narration_words: 1 },
      { n_storyboard: 2 },
      { ref_audio: "res_0123456789abcdefghijklmnop" },
      { template_params: { unexpected: true } },
      { api_video_params: { caption_color: "black" } },
      { tts_inference_mode: "workflow" },
      { tts_speed: 0.8 },
      { tts_workflow: "workflow.audio.other" },
      { video_fps: 24 },
      { voice_id: "other-voice" },
    ];
    const mismatches = [
      ...configMismatches.map((config) => withConfigState(base, config)),
      withConfigState(base, {}, { title: "Other title" }),
      standardContextSchema.parse({
        ...base,
        input: { ...base.input, authoring: { ...base.input.authoring, output: { schema_version: 1, width: 720, height: 1920, fps: { numerator: 30, denominator: 1 }, duration_frames: 150, duration_tolerance_frames: 0 } } },
      }),
      standardContextSchema.parse({
        ...base,
        input: {
          ...base.input,
          visual: { ...base.input.visual, max_prompt_words: 59 },
        },
      }),
    ];

    for (const context of mismatches) {
      const harness = createHarness();
      await expect(produceAssets(
        context,
        harness.services,
        new AbortController().signal,
        harness.runtime,
      )).rejects.toEqual(planningStateFailure);
      expect(harness.resolveRequests).toEqual([]);
      expect(harness.operations).toEqual([]);
    }
  });

  it("rejects workflow speech without a registered workflow identity before capability use", async () => {
    const providerDirectSpeech: StandardCapabilityDescriptor = {
      adapter: { id: "runninghub", version: "1.0.0" },
      execution: "direct",
      media_kind: "audio",
      registry_identity: null,
      runninghub_eligible: false,
      selection: {
        model_id: "audio-reviewed",
        profile_id: profileId,
        provider_id: "runninghub",
      },
      supports_cancel: false,
    };
    expect(() =>
      contextFixture({
        category: "static",
        frameCount: 1,
        speechWorkflow: true,
        speechWorkflowId: false,
      })
    ).toThrow();
    expect(providerDirectSpeech.selection).toMatchObject({
      profile_id: profileId,
    });
  });

  it("produces ordered original image and speech sources on the immutable authored clock",async()=>{
    const harness=createHarness(),result=await produceAssets(contextFixture(),harness.services,new AbortController().signal,harness.runtime);
    expect(harness.operations).toEqual(["speech:0","visual:0","speech:1","visual:1"]);
    expect(result.storyboard?.frames.map(frame=>[frame.duration,frame.audio_path,frame.image_path,frame.video_segment_path])).toEqual([[5,"frames/0/speech.wav","frames/0/visual.png",null],[5,"frames/1/speech.wav","frames/1/visual.png",null]]);
    expect(result.inventory.map(item=>[item.frame_index,item.operation])).toEqual([[0,"speech"],[0,"visual"],[1,"speech"],[1,"visual"]]);
    expect(harness.progress).toEqual([0.25,0.5,0.75,1]);expect(result.progress).toEqual({completed_work:4,total_work:4});expect(harness.segmentJobs).toEqual([]);expect(Object.isFrozen(result)).toBe(true);expect(Object.isFrozen(result.inventory)).toBe(true);
  });

  it.each([
    ["static", [], 4],
    ["image", ["image"], 4],
    ["video", ["video"], 4],
  ] as const)(
    "routes authored %s shots through only their exact visual capability",
    async (category, visualKinds, totalWork) => {
      const harness = createHarness();
      const result = await produceAssets(
        contextFixture({ category }),
        harness.services,
        new AbortController().signal,
        harness.runtime,
      );

      expect(harness.resolveRequests.filter(({ media_kind }) =>
        media_kind !== "audio").map(({ media_kind }) => media_kind)).toEqual(visualKinds.flatMap(kind => [kind, kind]));
      expect(harness.staticRenders).toEqual([]);
      expect(harness.renders).toEqual([]);
      expect(result.progress).toEqual({ completed_work: totalWork, total_work: totalWork });
      expect(result.storyboard?.frames.map((frame) => ({
        image: frame.image_path,
        video: frame.video_path,
      }))).toEqual(
        category === "static"
          ? [{ image: null, video: null }, { image: null, video: null }]
          : category === "image"
            ? [
              { image: "frames/0/visual.png", video: null },
              { image: "frames/1/visual.png", video: null },
            ]
            : [
              { image: null, video: "frames/0/visual.mp4" },
              { image: null, video: "frames/1/visual.mp4" },
            ],
      );
    },
  );

  it.each(["image", "video"] as const)(
    "keeps template render parameters out of direct %s provider requests",
    async (category) => {
      const harness = createHarness();

      await produceAssets(
        contextFixture({ category, frameCount: 1 }),
        harness.services,
        new AbortController().signal,
        harness.runtime,
      );

      expect(harness.directVisualParameters).toEqual([{}]);
      expect(harness.renders).toEqual([]); expect(harness.staticRenders).toEqual([]);
    },
  );

  it("submits, durably registers, and collects workflow speech by the exact request", async () => {
    const harness = createHarness({
      descriptor: (request) => request.media_kind === "audio"
        ? workflowDescriptor("audio")
        : directVisualDescriptor(request.media_kind),
    });
    const result = await produceAssets(
      contextFixture({ category: "static", frameCount: 1, speechWorkflow: true }),
      harness.services,
      new AbortController().signal,
      harness.runtime,
    );

    expect(harness.operations.slice(0, 3)).toEqual([
      "speech-submit:0",
      "register:frame.0.speech",
      "speech-collect:0",
    ]);
    expect(harness.registered.get("frame.0.speech")).toBe("job_speech_0");
    expect(harness.submissions).toHaveLength(1);
    expect(harness.collections[0]).toEqual({
      external_task_ref: "job_speech_0",
      request: harness.submissions[0],
    });
    expect(harness.collections[0]!.request).toBe(harness.submissions[0]);
    expect(result.storyboard?.frames[0]?.audio_path).toBe("frames/0/speech.wav");
  });

  it("resumes workflow collection from the saved external ref without resubmitting", async () => {
    const harness = createHarness({
      descriptor: (request) => request.media_kind === "audio"
        ? workflowDescriptor("audio")
        : directVisualDescriptor(request.media_kind),
    });
    harness.registered.set("frame.0.speech", "job_saved_0");

    await produceAssets(
      contextFixture({ category: "static", frameCount: 1, speechWorkflow: true }),
      harness.services,
      new AbortController().signal,
      harness.runtime,
    );

    expect(harness.submissions).toEqual([]);
    expect(harness.collections).toHaveLength(1);
    expect(harness.collections[0]?.external_task_ref).toBe("job_saved_0");
    expect(harness.operations).not.toContain("register:frame.0.speech");
  });

  it.each([true, false])(
    "cleans up post-submit registration cancellation when cancel support=%s",
    async (supportsCancel) => {
      const controller = new AbortController();
      const registrationEntered = deferred();
      const registrationRelease = deferred();
      const harness = createHarness({
        cancel: async () => {
          throw new Error("cleanup failure must be suppressed");
        },
        descriptor: (request) => request.media_kind === "audio"
          ? workflowDescriptor("audio", "runninghub", supportsCancel)
          : directVisualDescriptor(request.media_kind),
        register: async () => {
          registrationEntered.resolve();
          await registrationRelease.promise;
        },
      });
      const execution = produceAssets(
        contextFixture({ category: "static", frameCount: 1, speechWorkflow: true }),
        harness.services,
        controller.signal,
        harness.runtime,
      );

      await registrationEntered.promise;
      controller.abort();
      registrationRelease.reject(new DOMException("Aborted", "AbortError"));

      await expect(execution).rejects.toEqual({
        code: "TASK_CANCELLED",
        message: "Pipeline execution cancelled",
        retryable: false,
      });
      expect(harness.collections).toEqual([]);
      expect(harness.cancellations).toHaveLength(supportsCancel ? 1 : 0);
      if (supportsCancel) {
        expect(harness.cancellations[0]).toEqual({
          external_task_ref: "job_speech_0",
          request: harness.submissions[0],
        });
        expect(harness.cancellations[0]!.request).toBe(harness.submissions[0]);
      }
    },
  );

  it.each([true, false])(
    "normalizes workflow cancellation and cancel support=%s",
    async (supportsCancel) => {
      const controller = new AbortController();
      const collectionStarted = vi.fn();
      const harness = createHarness({
        collect: async (_request, signal) => {
          collectionStarted();
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener(
              "abort",
              () => reject(new DOMException("Aborted", "AbortError")),
              { once: true },
            );
          });
          throw new Error("unreachable");
        },
        descriptor: (request) => request.media_kind === "audio"
          ? workflowDescriptor("audio", "runninghub", supportsCancel)
          : directVisualDescriptor(request.media_kind),
      });
      const execution = produceAssets(
        contextFixture({ category: "static", frameCount: 1, speechWorkflow: true }),
        harness.services,
        controller.signal,
        harness.runtime,
      );

      await waitFor(() => collectionStarted.mock.calls.length === 1);
      controller.abort();

      await expect(execution).rejects.toEqual({
        code: "TASK_CANCELLED",
        message: "Pipeline execution cancelled",
        retryable: false,
      });
      expect(harness.cancellations).toHaveLength(supportsCancel ? 1 : 0);
    },
  );

  it("validates resolver request/result correlation before using descriptors", async () => {
    const harness = createHarness({
      descriptor: () => workflowDescriptor("video"),
    });

    await expect(produceAssets(
      contextFixture({ category: "static", frameCount: 1 }),
      harness.services,
      new AbortController().signal,
      harness.runtime,
    )).rejects.toThrow();
    expect(harness.operations).toEqual([]);
  });

  it.each([
    ["runninghub", 2],
    ["replicate", 1],
  ] as const)(
    "uses configured concurrency only for validated %s workflow descriptors",
    async (adapter, expectedMax) => {
      const gate = releaseGate(3);
      const harness = createHarness({
        descriptor: (request) => request.media_kind === "audio"
          ? directSpeechDescriptor
          : workflowDescriptor("image", adapter),
        speechStarted: (index) => gate.wait(index),
      });
      const execution = produceAssets(
        contextFixture({
          category: "image",
          concurrency: 2,
          frameCount: 3,
          visualProvider: adapter,
          visualWorkflow: true,
        }),
        harness.services,
        new AbortController().signal,
        harness.runtime,
      );

      await waitFor(() => gate.started.length === expectedMax);
      expect(gate.maxActive).toBe(expectedMax);
      if (adapter === "runninghub") {
        gate.release(1);
        await waitFor(() => gate.started.length === 3);
        gate.release(2);
        gate.release(0);
      } else {
        for (let index = 0; index < 3; index += 1) {
          gate.release(index);
          await waitFor(() => gate.started.length >= Math.min(index + 2, 3));
        }
      }
      const result = await execution;
      expect(gate.maxActive).toBe(expectedMax);
      expect(result.inventory.map(({ frame_index }) => frame_index)).toEqual([
        0, 0,
        1, 1,
        2, 2,
      ]);
    },
  );

  it("rejects a foreign artifact before it can enter context", async () => {
    const harness = createHarness({ owner: otherTaskId });

    await expect(produceAssets(
      contextFixture({ category: "static", frameCount: 1 }),
      harness.services,
      new AbortController().signal,
      harness.runtime,
    )).rejects.toThrow();
    expect(harness.operations).toEqual(["speech:0"]);
  });

  // Canonical codec/canvas/audio validation now belongs to common final publication;
  // the corresponding malformed-output matrix is in standard-post-production.test.ts.

});

it.each(["loop", "truncate"] as const)("keeps independent protected music with no narration (%s)", async mode => {
  const harness = createHarness(), original = contextFixture({ frameCount: 1 });
  const music = resourceRefSchema.parse({ schema_version: 1, id: `res_${"m".repeat(26)}`, task_id: taskId, digest: "a".repeat(64) });
  const context = standardContextSchema.parse({ ...original, input: { ...original.input, speech: null, bgm: { mode, music, volume: 0.25 }, authoring: { schema_version: 1, narration: false, visual_kind: "image" } } });
  const initialized = await initializeStoryboard(context, { clock: harness.services.clock, taskId });
  const produced = await produceAssets(initialized, { ...harness.services, composition: { compose: async () => { throw Error("not_this_stage"); }, materialize: async request => {
    expect(request.source).toEqual({ kind: "task-resource", ref: music }); expect(request.kind).toBe("audio");
    return { artifact: artifactRefSchema.parse({ schema_version: 1, id: `art_${"m".repeat(26)}`, task_id: taskId, kind: "audio", digest: music.digest }), path: "assets/music.wav", size: 99, probe: audioProbe(2), source_receipt: music };
  } } }, new AbortController().signal, harness.runtime);
  const work = standardAuthoredWork(produced);
  expect(work.audio_tracks).toHaveLength(1);
  expect(work.audio_tracks[0]).toMatchObject({ role: "music", locked: true });
  expect(work.audio_tracks[0]?.clips.map(clip => [clip.start_frame, clip.duration_frames, clip.source_in_frame, clip.gain])).toEqual(mode === "loop" ? [[0, 60, 0, 0.25], [60, 60, 0, 0.25], [120, 30, 0, 0.25]] : [[0, 60, 0, 0.25]]);
});

it("produces a graphic source without the old whole-template renderer", async () => {
  const harness = createHarness(), original = contextFixture({ frameCount: 1 });
  const context = standardContextSchema.parse({ ...original, input: { ...original.input, speech: null, authoring: { schema_version: 1, narration: false, visual_kind: "graphic" } } });
  const initialized = await initializeStoryboard(context, { clock: harness.services.clock, taskId });
  const produced = await produceAssets(initialized, { ...harness.services, assets: { ...harness.services.assets,
    publishStatic: async () => { throw Error("old_template_renderer"); },
    publishGraphic: async () => ({ artifact: artifactRefSchema.parse({ schema_version: 1, id: `art_${"g".repeat(26)}`, task_id: taskId, kind: "image", digest: "f".repeat(64) }), path: "assets/graphic.png", size: 99 }),
  } }, new AbortController().signal, harness.runtime);
  const work = standardAuthoredWork(produced);
  expect(work.shots[0]?.caption).toBe(context.narrations[0]);
  expect(work.artifacts[0]?.kind).toBe("image"); expect(harness.renders).toEqual([]);
});

it.each(["supported","locked-unsupported","optional-unsupported"])("projects actual image generation continuity requests: %s",async mode=>{
 const {creationFixture}=await import("../../application/test/creation-fixture.js"),{buildProductionPlan,canonicalCreationValue,defaultProductionPhasePolicy,productionPhaseTargets}=await import("@onepix/application"),{createHash}=await import("node:crypto");
 const hash=(v:unknown)=>createHash("sha256").update(canonicalCreationValue(v)).digest("hex"),document=creationFixture();document.shots=document.shots.slice(0,1);document.shots[0]!.duration_frames=150;document.shots[0]!.intent="Narration 0";document.timeline.clips=document.timeline.clips.slice(0,1);document.timeline.clips[0]!.duration_frames=150;document.brief.output.duration_frames=150;
 document.continuity={schema_version:1,visual_pins:[{id:"hero",kind:"character",artifact:{id:"image_a",revision:0},locked:mode!=="optional-unsupported"}],voice_pins:[]};document.shots[0]!.continuity={visuals:[{pin_id:"hero",role:"reference_image"}]};
 const policy=defaultProductionPhasePolicy(),request_digest=hash("request"),ref=resourceRefSchema.parse({schema_version:1,id:`res_${"a".repeat(26)}`,task_id:taskId,digest:"a".repeat(64)}),artifact=artifactRefSchema.parse({schema_version:1,id:`art_${"z".repeat(26)}`,task_id:taskId,kind:"image",digest:ref.digest});
 const canonical={schema_version:1 as const,task_id:taskId,pipeline_id:"standard" as const,context:{},title:document.brief.title,objective:document.brief.objective,output:document.brief.output,narration_requested:false,shots:[{id:"shot_1",text:"Narration 0",visual_prompt:"Visual 0",duration_frames:150}]};
 const plan=buildProductionPlan({phase_id:"phase",request_digest,checkpoint_digest:hash("checkpoint"),canonical,prepared:document,current:document,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest,policy_digest:hash(policy),draft_digest:hash(document),targets:productionPhaseTargets(document)},parent_allowance_digest:hash("allowance"),feedback_event_ids:[]},hash);
 const base=contextFixture({frameCount:1}),context=standardContextSchema.parse({...base,input:{...base.input,speech:null,authoring:{schema_version:1,narration:false,visual_kind:"image",output:document.brief.output,shots:[{id:"shot_1",visual_kind:"image",duration_frames:150}]}},production_plan:plan,production_preparation:{schema_version:1,phase_id:"phase",request_digest,status:"unavailable",reason:"fixture",draft:document,draft_ref:ref,assessment_ref:ref,continuity_sources:[{selection:{kind:"creation-work",original:{id:"image_a",revision:0},target:{role:"continuity",shot_id:"shot_1",pin_id:"hero",input_role:"reference_image"}},artifact,resource:ref,source_receipt:ref}]}});
 const initialized=await initializeStoryboard(context,{clock:{now:()=>new Date("2026-10-02T00:00:00Z")},taskId});
 const h=createHarness(),generate=vi.fn(h.services.assets.generateImage),services={...h.services,capabilities:{resolve:async()=>({...directVisualDescriptor("image"),input_roles:mode==="supported"?["reference_image"]:[]})},assets:{...h.services.assets,generateImage:generate}};
 if(mode==="locked-unsupported"){await expect(produceAssets(initialized,services as StandardServices,new AbortController().signal,h.runtime)).rejects.toThrow("continuity_required_role_unsupported");expect(generate).not.toHaveBeenCalled();}
 else{const output=await produceAssets(initialized,services as StandardServices,new AbortController().signal,h.runtime);expect(generate.mock.calls[0]![0].inputs).toEqual(mode==="supported"?[{kind:"reference_image",resource:ref}]:[]);expect((output as unknown as {continuity_results:unknown[]}).continuity_results).toEqual([expect.objectContaining({pin_id:"hero",status:mode==="supported"?"applied":"unsupported"})]);}
});

it.each(["supported","locked-unsupported","explicit-narration","locked-audio","explicit-silence"])("projects actual TTS requests from retained voice pins: %s",async mode=>{
 const {creationFixture}=await import("../../application/test/creation-fixture.js"),{buildProductionPlan,canonicalCreationValue,defaultProductionPhasePolicy,productionPhaseTargets}=await import("@onepix/application"),{createHash}=await import("node:crypto");
 const hash=(v:unknown)=>createHash("sha256").update(canonicalCreationValue(v)).digest("hex"),document=creationFixture();document.shots=document.shots.slice(0,1);document.shots[0]!.duration_frames=150;document.shots[0]!.intent="Narration 0";document.timeline.clips=document.timeline.clips.slice(0,1);document.timeline.clips[0]!.duration_frames=150;document.brief.output.duration_frames=150;
 document.continuity={schema_version:1,visual_pins:[{id:"hero",kind:"character",artifact:{id:"image_a",revision:0},locked:true}],voice_pins:[{id:"narrator",selection:speechSelection,voice_id:"pinned_voice",speed:0.85,locked:true}]};document.shots[0]!.continuity={visuals:[{pin_id:"hero",role:"reference_image"}],voice_pin_id:"narrator"};
 if(mode==="locked-audio"){document.artifacts.push({id:"locked_audio",revision:0,kind:"audio",digest:"d".repeat(64),dependencies:[],content:artifactRefSchema.parse({schema_version:1,id:`art_${"d".repeat(26)}`,task_id:taskId,kind:"audio",digest:"d".repeat(64)})});document.audio_tracks.push({id:"locked_narration",role:"narration",locked:true,clips:[{id:"original_audio",artifact:{id:"locked_audio",revision:0},start_frame:0,duration_frames:150,source_in_frame:0,gain:1}]});}
 const prepared=structuredClone(document);if(mode==="explicit-narration"||mode==="explicit-silence"){document.revision++;document.shots[0]!.narration={schema_version:1,parts:mode==="explicit-silence"?[]:["Explicit spoken text."]};}
 const policy=defaultProductionPhasePolicy(),request_digest=hash("request"),ref=resourceRefSchema.parse({schema_version:1,id:`res_${"a".repeat(26)}`,task_id:taskId,digest:"a".repeat(64)}),artifact=artifactRefSchema.parse({schema_version:1,id:`art_${"z".repeat(26)}`,task_id:taskId,kind:"image",digest:ref.digest});
 const canonical={schema_version:1 as const,task_id:taskId,pipeline_id:"standard" as const,context:{},title:document.brief.title,objective:document.brief.objective,output:document.brief.output,narration_requested:true,shots:[{id:"shot_1",text:"Narration 0",visual_prompt:"Visual 0",duration_frames:150}]};
 const plan=buildProductionPlan({phase_id:"phase",request_digest,checkpoint_digest:hash("checkpoint"),canonical,prepared,current:document,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest,policy_digest:hash(policy),draft_digest:hash(prepared),targets:productionPhaseTargets(prepared)},parent_allowance_digest:hash("allowance"),feedback_event_ids:mode==="explicit-narration"||mode==="explicit-silence"?["actual_user_narration"]:[]},hash);
 const base=contextFixture({frameCount:1}),context=standardContextSchema.parse({...base,input:{...base.input,speech:base.input.speech,authoring:{schema_version:1,narration:true,visual_kind:"image",output:document.brief.output,shots:[{id:"shot_1",visual_kind:"image",duration_frames:150}]}},production_plan:plan,production_preparation:{schema_version:1,phase_id:"phase",request_digest,status:"unavailable",reason:"fixture",draft:prepared,draft_ref:ref,assessment_ref:ref,continuity_sources:[{selection:{kind:"creation-work",original:{id:"image_a",revision:0},target:{role:"continuity",shot_id:"shot_1",pin_id:"hero",input_role:"reference_image"}},artifact,resource:ref,source_receipt:ref}]}});
 const initialized=(await import("../src/production-plan.js")).applyProductionPlan("standard",await initializeStoryboard(context,{clock:{now:()=>new Date("2026-10-02T00:00:00Z")},taskId}),plan);
 const h=createHarness(),synthesize=vi.fn(h.services.assets.synthesizeSpeech),generate=vi.fn(h.services.assets.generateImage),services={...h.services,capabilities:{resolve:async(request:StandardCapabilityResolveRequest)=>request.media_kind==="audio"?{...directSpeechDescriptor,speech_configuration:{voice_ids:mode!=="locked-unsupported"?["pinned_voice"]:["different_voice"],custom_voice_id_allowed:false,speed:{min:0.5,max:2},reference_audio:false}}:{...directVisualDescriptor("image"),input_roles:["reference_image"]}},assets:{...h.services.assets,synthesizeSpeech:synthesize,generateImage:generate}};
 if(mode==="locked-unsupported"){await expect(produceAssets(initialized,services as StandardServices,new AbortController().signal,h.runtime)).rejects.toThrow("continuity_required_voice_unsupported");expect(synthesize).not.toHaveBeenCalled();expect(generate).not.toHaveBeenCalled();}
 else{const output=await produceAssets(initialized,services as StandardServices,new AbortController().signal,h.runtime);if(mode==="locked-audio"||mode==="explicit-silence"){expect(synthesize).not.toHaveBeenCalled();return;}expect(synthesize.mock.calls[0]![0]).toMatchObject({text:mode==="explicit-narration"?"Explicit spoken text.":"Narration 0"});expect(synthesize.mock.calls[0]![0]).toMatchObject({selection:speechSelection,voice:"pinned_voice",speed:0.85,task_id:taskId});expect(output.continuity_results).toContainEqual({shot_id:"shot_1",pin_id:"narrator",role:"voice",status:"applied"});}
});

it.each(["supported","two-references","locked-unsupported","optional-unsupported"])("projects actual video generation continuity requests: %s",async mode=>{
 const {creationFixture}=await import("../../application/test/creation-fixture.js"),{buildProductionPlan,canonicalCreationValue,defaultProductionPhasePolicy,productionPhaseTargets}=await import("@onepix/application"),{createHash}=await import("node:crypto");
 const hash=(v:unknown)=>createHash("sha256").update(canonicalCreationValue(v)).digest("hex"),document=creationFixture();document.shots=document.shots.slice(0,1);document.shots[0]!.duration_frames=150;document.shots[0]!.intent="Narration 0";document.timeline.clips=document.timeline.clips.slice(0,1);document.timeline.clips[0]!.duration_frames=150;document.brief.output.duration_frames=150;
 const inputRole=mode==="two-references"?"reference_image":"first_frame";
 document.continuity={schema_version:1,visual_pins:[{id:"hero",kind:"character",artifact:{id:"image_a",revision:0},locked:mode!=="optional-unsupported"}],voice_pins:[]};document.shots[0]!.continuity={visuals:[{pin_id:"hero",role:inputRole}]};
 const policy=defaultProductionPhasePolicy(),request_digest=hash("request"),ref=resourceRefSchema.parse({schema_version:1,id:`res_${"a".repeat(26)}`,task_id:taskId,digest:"a".repeat(64)}),artifact=artifactRefSchema.parse({schema_version:1,id:`art_${"z".repeat(26)}`,task_id:taskId,kind:"image",digest:ref.digest});
 const second=resourceRefSchema.parse({...ref,id:`res_${"b".repeat(26)}`,digest:"b".repeat(64)});
 if(mode==="two-references"){
  const original=document.artifacts[1]!;if(original.kind!=="image")throw Error("Second character image fixture");original.digest=second.digest;original.content={...original.content,digest:second.digest};
  document.continuity.visual_pins.push({id:"companion",kind:"character",artifact:{id:"image_b",revision:0},locked:true});document.shots[0]!.continuity!.visuals.push({pin_id:"companion",role:"reference_image"});
 }
 const canonical={schema_version:1 as const,task_id:taskId,pipeline_id:"standard" as const,context:{},title:document.brief.title,objective:document.brief.objective,output:document.brief.output,narration_requested:false,shots:[{id:"shot_1",text:"Narration 0",visual_prompt:"Visual 0",duration_frames:150}]};
 const plan=buildProductionPlan({phase_id:"phase",request_digest,checkpoint_digest:hash("checkpoint"),canonical,prepared:document,current:document,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest,policy_digest:hash(policy),draft_digest:hash(document),targets:productionPhaseTargets(document)},parent_allowance_digest:hash("allowance"),feedback_event_ids:[]},hash);
 const base=contextFixture({frameCount:1,category:"video"}),context=standardContextSchema.parse({...base,input:{...base.input,speech:null,authoring:{schema_version:1,narration:false,visual_kind:"video",output:document.brief.output,shots:[{id:"shot_1",visual_kind:"video",duration_frames:150}]}},production_plan:plan,production_preparation:{schema_version:1,phase_id:"phase",request_digest,status:"unavailable",reason:"fixture",draft:document,draft_ref:ref,assessment_ref:ref,continuity_sources:[{selection:{kind:"creation-work",original:{id:"image_a",revision:0},target:{role:"continuity",shot_id:"shot_1",pin_id:"hero",input_role:inputRole}},artifact,resource:ref,source_receipt:ref},...(mode==="two-references"?[{selection:{kind:"creation-work",original:{id:"image_b",revision:0},target:{role:"continuity",shot_id:"shot_1",pin_id:"companion",input_role:"reference_image"}},artifact:{...artifact,id:`art_${"y".repeat(26)}`,digest:second.digest},resource:second,source_receipt:ref}]:[])]}});
 const initialized=await initializeStoryboard(context,{clock:{now:()=>new Date("2026-10-02T00:00:00Z")},taskId});
 const h=createHarness(),generate=vi.fn(h.services.assets.generateVideo),services={...h.services,capabilities:{resolve:async()=>({...directVisualDescriptor("video"),input_roles:mode==="two-references"?["reference_image"]:mode==="supported"?["first_frame"]:[]})},assets:{...h.services.assets,generateVideo:generate}};
 if(mode==="locked-unsupported"){await expect(produceAssets(initialized,services as StandardServices,new AbortController().signal,h.runtime)).rejects.toThrow("continuity_required_role_unsupported");expect(generate).not.toHaveBeenCalled();}
 else{const output=await produceAssets(initialized,services as StandardServices,new AbortController().signal,h.runtime);expect(generate.mock.calls[0]![0].inputs).toEqual(mode==="two-references"?[{kind:"reference_image",resource:ref},{kind:"reference_image",resource:second}]:mode==="supported"?[{kind:"first_frame",resource:ref}]:[]);expect((output as unknown as {continuity_results:unknown[]}).continuity_results).toEqual(mode==="two-references"?[expect.objectContaining({pin_id:"hero",status:"applied"}),expect.objectContaining({pin_id:"companion",status:"applied"})]:[expect.objectContaining({pin_id:"hero",status:mode==="supported"?"applied":"unsupported"})]);}
});

it.each(["resource","artifact"])("projects actual workflow continuity into its exact %s slot",async mode=>{
 const {creationFixture}=await import("../../application/test/creation-fixture.js"),{buildProductionPlan,canonicalCreationValue,defaultProductionPhasePolicy,productionPhaseTargets}=await import("@onepix/application"),{createHash}=await import("node:crypto");
 const hash=(v:unknown)=>createHash("sha256").update(canonicalCreationValue(v)).digest("hex"),document=creationFixture();document.shots=document.shots.slice(0,1);document.shots[0]!.duration_frames=150;document.shots[0]!.intent="Narration 0";document.timeline.clips=document.timeline.clips.slice(0,1);document.timeline.clips[0]!.duration_frames=150;document.brief.output.duration_frames=150;
 document.continuity={schema_version:1,visual_pins:[{id:"hero",kind:"character",artifact:{id:"image_a",revision:0},locked:true}],voice_pins:[]};document.shots[0]!.continuity={visuals:[{pin_id:"hero",role:"reference_image"}]};
 const policy=defaultProductionPhasePolicy(),request_digest=hash("request"),ref=resourceRefSchema.parse({schema_version:1,id:`res_${"a".repeat(26)}`,task_id:taskId,digest:"a".repeat(64)}),artifact=artifactRefSchema.parse({schema_version:1,id:`art_${"z".repeat(26)}`,task_id:taskId,kind:"image",digest:ref.digest});
 const canonical={schema_version:1 as const,task_id:taskId,pipeline_id:"standard" as const,context:{},title:document.brief.title,objective:document.brief.objective,output:document.brief.output,narration_requested:false,shots:[{id:"shot_1",text:"Narration 0",visual_prompt:"Visual 0",duration_frames:150}]};
 const plan=buildProductionPlan({phase_id:"phase",request_digest,checkpoint_digest:hash("checkpoint"),canonical,prepared:document,current:document,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest,policy_digest:hash(policy),draft_digest:hash(document),targets:productionPhaseTargets(document)},parent_allowance_digest:hash("allowance"),feedback_event_ids:[]},hash);
 const base=contextFixture({frameCount:1,visualWorkflow:true}),context=standardContextSchema.parse({...base,input:{...base.input,speech:null,authoring:{schema_version:1,narration:false,visual_kind:"image",output:document.brief.output,shots:[{id:"shot_1",visual_kind:"image",duration_frames:150}]}},production_plan:plan,production_preparation:{schema_version:1,phase_id:"phase",request_digest,status:"unavailable",reason:"fixture",draft:document,draft_ref:ref,assessment_ref:ref,continuity_sources:[{selection:{kind:"creation-work",original:{id:"image_a",revision:0},target:{role:"continuity",shot_id:"shot_1",pin_id:"hero",input_role:"reference_image"}},artifact,resource:ref,source_receipt:ref}]}});
 const initialized=await initializeStoryboard(context,{clock:{now:()=>new Date("2026-10-02T00:00:00Z")},taskId});
 const h=createHarness(),submit=vi.fn(h.services.assets.submitWorkflow),services={...h.services,capabilities:{resolve:async()=>({...workflowDescriptor("image"),reference_inputs:{workflow_digest:"d".repeat(64),inputs:[{parameter:"reference_image",source:mode as "resource"|"artifact",required:true}]}})},assets:{...h.services.assets,submitWorkflow:submit}};
 const output=await produceAssets(initialized,services as StandardServices,new AbortController().signal,h.runtime);expect(submit.mock.calls[0]![0].resources).toEqual(mode==="resource"?[ref]:[]);expect(submit.mock.calls[0]![0].artifacts).toEqual(mode==="artifact"?[artifact]:[]);expect(output.continuity_results).toContainEqual({shot_id:"shot_1",pin_id:"hero",role:"reference_image",status:"applied",resource:ref});
});

it("submits native workflow image sizes while preserving the final canvas", async () => {
  const harness = createHarness({ descriptor: () => workflowDescriptor("image") });
  const base = contextFixture({ frameCount: 2, visualWorkflow: true });
  const canvas = { width: 1080, height: 1920 };
  const nativeSize = { width: 768, height: 1024 };
  const context = standardContextSchema.parse({
    ...base,
    input: {
      ...base.input,
      speech: null,
      authoring: {
        schema_version: 1,
        narration: false,
        visual_kind: "image",
        shots: [
          { id: "native", visual_kind: "image", image_size: nativeSize },
          { id: "default", visual_kind: "image" },
        ],
      },
    },
  });
  const initialized = await initializeStoryboard(context, { clock: harness.services.clock, taskId });
  const produced = await produceAssets(initialized, harness.services, new AbortController().signal, harness.runtime);

  expect(harness.submissions.map(({ parameters }) => parameters)).toEqual([
    expect.objectContaining({ frame_index: 0, operation: "image", ...nativeSize }),
    expect.objectContaining({ frame_index: 1, operation: "image", ...canvas }),
  ]);
  expect(harness.registered).toEqual(new Map([
    ["frame.0.image.authored-size", "job_image_0"],
    ["frame.1.image", "job_image_1"],
  ]));
  expect(standardAuthoredWork(produced).brief.output).toMatchObject(canvas);
});

it.each([
  { key: "frame.0.image", width: 1080, height: 1920 },
  { key: "frame.0.image.authored-size", width: 768, height: 1024 },
])("collects the exact saved workflow image request for $key", async ({ key, width, height }) => {
  const descriptor = workflowDescriptor("image");
  const harness = createHarness({ descriptor: () => descriptor });
  harness.registered.set(key, "job_saved_image");
  const base = contextFixture({ frameCount: 1, visualWorkflow: true });
  const context = standardContextSchema.parse({
    ...base,
    input: {
      ...base.input,
      speech: null,
      authoring: {
        ...base.input.authoring,
        narration: false,
        shots: [{ id: "native", visual_kind: "image", image_size: { width: 768, height: 1024 } }],
      },
    },
  });
  const initialized = await initializeStoryboard(context, { clock: harness.services.clock, taskId });
  await produceAssets(initialized, harness.services, new AbortController().signal, harness.runtime);

  expect(harness.submissions).toEqual([]);
  expect(harness.registered).toEqual(new Map([[key, "job_saved_image"]]));
  expect(harness.collections).toEqual([{
    external_task_ref: "job_saved_image",
    request: {
      artifacts: [], resources: [], correlation_id: `correlation_${"0".repeat(24)}im`,
      parameters: { caption_color: "white", frame_index: 0, height, operation: "image", prompt: "Visual 0", width },
      selection: descriptor.selection, task_id: taskId,
    },
  }]);
});

it.each(["supported","unsupported","unknown"] as const)("preflights mixed native video sizes before generation (%s)", async mode => {
  const h = createHarness(), base = contextFixture({category:"video",frameCount:3});
  const hd = {width:1920,height:1080}, medium = {width:1280,height:720}, small = {width:854,height:480};
  const sizes = [undefined,medium,small];
  const output = {schema_version:1,...hd,fps:{numerator:30,denominator:1},duration_frames:450,duration_tolerance_frames:0};
  const input = {...base.input,speech:null,authoring:{schema_version:1,narration:false,visual_kind:"video",output,
    shots:sizes.map((size,index)=>({id:`shot_${index}`,visual_kind:"video",duration_frames:150,...(size && {video_size:size})}))}};
  const context = await initializeStoryboard(standardContextSchema.parse({...base,input}),{clock:h.services.clock,taskId});
  const configuration = {max_reference_images:10,max_reference_audio:5,frames_and_references:"separate" as const,
    last_frame_requires_first:true,audio_reference_requires_image:false,native_audio:true,default_generate_audio:true,
    min_duration_seconds:4,max_duration_seconds:30,output_sizes:mode==="unsupported"?[hd,medium]:[hd,medium,small]};
  const generateVideo = vi.fn(h.services.assets.generateVideo);
  const services = {...h.services,assets:{...h.services.assets,generateVideo},capabilities:{
    resolve:async()=>({...directVisualDescriptor("video"),...(mode!=="unknown" && {direct_video:configuration})})}};
  if (mode!=="supported") {
    await expect(produceAssets(context,services,new AbortController().signal,h.runtime)).rejects.toThrow("standard_video_size_unsupported");
    expect(generateVideo).not.toHaveBeenCalled();
    return;
  }
  const produced = await produceAssets(context,services,new AbortController().signal,h.runtime);
  expect(generateVideo.mock.calls.map(([{width,height,minimum_duration_seconds}])=>[width,height,minimum_duration_seconds])).toEqual([
    [1920,1080,5],[1280,720,5],[854,480,5],
  ]);
  expect(standardAuthoredWork(produced).brief.output).toEqual(output);
});

it.each([false,true])("keeps portrait output while binding legal declared material size; explicit invalid=%s",async explicit=>{
 const h=createHarness(),base=contextFixture({frameCount:1});
 const context=standardContextSchema.parse({...base,input:{...base.input,speech:null,authoring:{schema_version:1,narration:false,visual_kind:"image",shots:[{id:"portrait",visual_kind:"image",...(explicit?{image_size:{width:1080,height:1920}}:{})}]}}});
 const dimensions={schema_version:1 as const,id:"openai-image.gpt-image-2",version:"1",dimensions:{kind:"range" as const,multiple:16,min_edge:16,max_edge:3840,min_pixels:655360,max_pixels:8294400,max_aspect_ratio:3}};
 const generate=vi.fn(h.services.assets.generateImage),services={...h.services,capabilities:{resolve:async()=>({...directVisualDescriptor("image"),image_configuration:dimensions})},assets:{...h.services.assets,generateImage:generate}};
 const initialized=await initializeStoryboard(context,{clock:h.services.clock,taskId});
 if(explicit){await expect(produceAssets(initialized,services,new AbortController().signal,h.runtime)).rejects.toBeDefined();expect(generate).not.toHaveBeenCalled();return;}
 const result=await produceAssets(initialized,services,new AbortController().signal,h.runtime);
 expect(generate).toHaveBeenCalledWith(expect.objectContaining({width:1088,height:1920,dimension_constraints:dimensions}),expect.anything());
 expect(standardAuthoredWork(result).brief.output).toMatchObject({width:1080,height:1920});
});

it("selects a supported native image for a 720p work canvas", async () => {
  const base = contextFixture({ frameCount: 1 });
  const output = {
    schema_version: 1 as const, width: 1280, height: 720,
    fps: { numerator: 30, denominator: 1 }, duration_frames: 150, duration_tolerance_frames: 0,
  };
  const imageConfiguration = {
    schema_version: 1 as const, id: "seedream-image.doubao-seedream-5-0-260128", version: "260128",
    include_in_unchanged_request: false as const,
    dimensions: { kind: "sizes" as const, sizes: [
      { width: 1920, height: 1080 }, { width: 1080, height: 1920 }, { width: 2048, height: 2048 },
    ] },
  };
  const harness = createHarness({
    descriptor: () => ({ ...directVisualDescriptor("image"), image_configuration: imageConfiguration }),
  });
  const generateImage = vi.fn(harness.services.assets.generateImage);
  const input = { ...base.input, speech: null, authoring: { ...base.input.authoring, narration: false, output } };
  const initialized = await initializeStoryboard(standardContextSchema.parse({ ...base, input }), { clock: harness.services.clock, taskId });
  const services = { ...harness.services, assets: { ...harness.services.assets, generateImage } };
  const produced = await produceAssets(initialized, services, new AbortController().signal, harness.runtime);

  expect(generateImage).toHaveBeenCalledWith(expect.objectContaining({
    width: 1920, height: 1080, dimension_constraints: imageConfiguration,
  }), expect.anything());
  expect(standardAuthoredWork(produced).brief.output).toEqual(output);
});

it.each(["photographic","watercolor","ink"] as const)("accepts a two-person three-shot scene with %s guidance, exact identities and retained audio",async medium=>{
 const {creationFixture}=await import("../../application/test/creation-fixture.js");
 const {buildProductionPlan,defaultProductionPhasePolicy,productionPhaseTargets,applyResolvedStylePlan}=await import("@onepix/application");
 const document=creationFixture(),h=createHarness(),hash=stylePlanDigest,request_digest=hash("scene-request");
 document.resource_bindings=[];document.brief.output.duration_frames=270;
 document.artifacts[2]={...document.artifacts[2]!,kind:"image",digest:artifact(22,"image").digest,content:artifact(22,"image")};
 document.shots.forEach((shot,index)=>{shot.intent=`Two people at one table ${index}`;shot.duration_frames=90;shot.locked.duration=true;shot.continuity={visuals:[{pin_id:"person-a",role:"reference_image"},{pin_id:"person-b",role:"reference_image"}]};});
 document.timeline.clips.forEach((clip,index)=>{clip.start_frame=index*90;clip.duration_frames=90;});
 document.artifacts.push({id:"dialogue",revision:0,kind:"audio",digest:artifact(70,"audio").digest,dependencies:[],content:artifact(70,"audio")});
 document.audio_tracks=[{id:"locked-dialogue",role:"narration",locked:true,clips:[{id:"dialogue-clip",artifact:{id:"dialogue",revision:0},start_frame:0,duration_frames:270,source_in_frame:0,gain:1}]}];
 document.continuity={schema_version:1,visual_pins:[{id:"person-a",kind:"character",artifact:{id:"image_a",revision:0},locked:true},{id:"person-b",kind:"character",artifact:{id:"image_b",revision:0},locked:true}],voice_pins:[],requirements:[
  {id:"cast",kind:"character",shot_ids:document.shots.map(shot=>shot.id),invariants:"Keep both faces and apparent ages unchanged in every shot.",visual_inputs:[{pin_id:"person-a",role:"reference_image"},{pin_id:"person-b",role:"reference_image"}]},
  {id:"winter",kind:"appearance",shot_ids:document.shots.map(shot=>shot.id),invariants:"Same blue coat and red scarf, without costume swaps.",visual_inputs:[{pin_id:"person-a",role:"reference_image"},{pin_id:"person-b",role:"reference_image"}]},
  {id:"final-look",kind:"style",shot_ids:document.shots.map(shot=>shot.id),invariants:`Retain ${medium} art mode and the same lighting palette.`,visual_inputs:[]}
 ]};
 const styleInput=stylePlanInputFixture();styleInput.task_id=taskId;const artSource=styleInput.sources.find(source=>source.body.schema_version===2&&source.body.style_type==="art")!;
 if(artSource.body.schema_version!==2||artSource.body.style_type!=="art")throw Error("Art fixture");
 artSource.body.spec.medium=medium;const {digest:oldDigest,...artRef}=artSource.metadata.ref;void oldDigest;artSource.metadata.ref.digest=hash({metadata:{...artSource.metadata,ref:artRef},body:artSource.body});
 const root=styleInput.sources[0]!;if(root.body.schema_version!==2||root.body.style_type!=="preset")throw Error("Preset fixture");root.body.spec.art={...artSource.metadata.ref,kind:"style"};
 const camera={metadata:{...artSource.metadata,ref:{...artSource.metadata.ref,id:"camera"}},body:{schema_version:2 as const,style_type:"camera" as const,description:"Camera intent",spec:{schema_version:1 as const,framing:"medium" as const,angle:"eye-level" as const,focal_intent:"preserve both faces",motion:"push-in" as const,strength:0.2,pacing:"unspecified" as const,transition:"unspecified" as const,applies_to:["image" as const,"video" as const],policy:{importance:"preferred" as const,mechanisms:["prompt-guidance" as const,"local-motion" as const]}}}};
 const {digest:cameraOld,...cameraRef}=camera.metadata.ref;void cameraOld;camera.metadata.ref.digest=hash({metadata:{...camera.metadata,ref:cameraRef},body:camera.body});root.body.spec.camera={...camera.metadata.ref,kind:"style"};styleInput.sources.push(camera);
 const {digest:rootOld,...rootRef}=root.metadata.ref;void rootOld;root.metadata.ref.digest=hash({metadata:{...root.metadata,ref:rootRef},body:root.body});styleInput.root=root.metadata.ref;styleInput.selection.preset={...root.metadata.ref,kind:"style"};
 const style=buildResolvedStylePlan({...styleInput,shots:document.shots.map(shot=>({id:shot.id,kind:"image",existing:false,locked:false}))},hash);
 const policy=defaultProductionPhasePolicy(),ref=resourceRefSchema.parse({schema_version:1,id:`res_${"a".repeat(26)}`,task_id:taskId,digest:"a".repeat(64)});
 const sources=document.shots.flatMap(shot=>["person-a","person-b"].map((pin,index)=>({selection:{kind:"creation-work",original:{id:index===0?"image_a":"image_b",revision:0},target:{role:"continuity",shot_id:shot.id,pin_id:pin,input_role:"reference_image"}},artifact:{...artifact(80+index,"image"),digest:document.artifacts[index]!.digest},resource:resourceRefSchema.parse({...ref,id:`res_${String(index).repeat(26)}`,digest:document.artifacts[index]!.digest}),source_receipt:ref})));
 const canonical={schema_version:1 as const,task_id:taskId,pipeline_id:"standard" as const,context:{},title:document.brief.title,objective:document.brief.objective,output:document.brief.output,narration_requested:true,shots:document.shots.map(shot=>({id:shot.id,text:shot.intent,visual_prompt:shot.intent,duration_frames:90}))};
 const production=buildProductionPlan({phase_id:"scene",request_digest,checkpoint_digest:hash("checkpoint"),canonical,prepared:document,current:document,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest,policy_digest:hash(policy),draft_digest:hash(document),targets:productionPhaseTargets(document)},parent_allowance_digest:hash("allowance"),feedback_event_ids:[]},hash);
 const base=contextFixture({frameCount:3}),context=standardContextSchema.parse({...base,resolved_style_plan:style,input:{...base.input,authoring:{schema_version:1,narration:true,visual_kind:"image",output:document.brief.output,shots:document.shots.map(shot=>({id:shot.id,visual_kind:"image",duration_frames:90}))}},production_plan:production,production_preparation:{schema_version:1,phase_id:"scene",request_digest,status:"unavailable",reason:"fixture",draft:document,draft_ref:ref,assessment_ref:ref,continuity_sources:sources}});
 const generate=vi.fn(async()=>({artifact:artifact(30+generate.mock.calls.length,"image"),path:`frames/${generate.mock.calls.length}/visual.png` as const,size:200})),speech=vi.fn(h.services.assets.synthesizeSpeech),record=vi.fn(async()=>ref);
 const services={...h.services,composition:{...h.services.composition!,recordStyleExecution:record},content:{...h.services.content,visualPrompts:async request=>request.narrations.map((_,index)=>"Two people at the same table. ".repeat(6)+index)},capabilities:{resolve:async()=>({...directVisualDescriptor("image"),input_roles:["reference_image"]})},assets:{...h.services.assets,generateImage:generate,synthesizeSpeech:speech}} as StandardServices;
 const planned=await planVisuals(context,services,new AbortController().signal),initialized=(await import("../src/production-plan.js")).applyProductionPlan("standard",await initializeStoryboard(planned,{clock:h.services.clock,taskId}),production),output=await produceAssets(initialized,services,new AbortController().signal,h.runtime);
 expect(generate).toHaveBeenCalledTimes(3);expect(record).toHaveBeenCalledTimes(3);expect(speech).not.toHaveBeenCalled();
 for(const [index,call] of generate.mock.calls.entries()){
  const request=(call as unknown as [Parameters<StandardServices["assets"]["generateImage"]>[0]])[0];
  expect(request.prompt).toContain("Keep both faces and apparent ages unchanged");expect(request.prompt).toContain("Same blue coat and red scarf");expect(request.prompt).toContain(`Retain ${medium} art mode`);
  expect(request.prompt).toContain(`medium: ${medium}`);expect(request.prompt).toContain("framing: medium");expect(request.inputs).toEqual(sources.filter(source=>source.selection.target.shot_id===document.shots[index]!.id).map(source=>({kind:"reference_image",resource:source.resource})));
 }
 const work=standardAuthoredWork(output);expect(work.shots.map(shot=>shot.duration_frames)).toEqual([90,90,90]);expect(work.audio_tracks).toEqual(document.audio_tracks);expect(work.brief.output).toEqual(document.brief.output);expect(work.shots.every(shot=>shot.visual_motion?.kind==="image_pan_zoom")).toBe(true);
 expect(applyResolvedStylePlan(document,style).audio_tracks).toEqual(document.audio_tracks);
});

it("preserves verbatim native video dialogue through planning and the provider request", async () => {
  const h = createHarness();
  const base = contextFixture({ frameCount: 2, category: "video" });
  const dialogue = "客在船头转身，镜头向上方缓缓拉远。".repeat(5) + "客亲口说：「寄蜉蝣于天地，渺沧海之一粟。」";
  const cutaway = "The moon reflects on the river.";
  const context = standardContextSchema.parse({ ...base, input: { ...base.input, speech: null, authoring: {
    schema_version: 1, narration: false, visual_kind: "video", shots: [
      { id: "dialogue", visual_kind: "video", visual_motion: { kind: "native_video" }, visual_intent: dialogue, source_audio: { gain: 1, locked: true } },
      { id: "cutaway", visual_kind: "video", visual_motion: { kind: "native_video" }, visual_intent: cutaway },
    ],
  } }, narrations: ["", ""], storyboard: null, visual_prompts: [null, null] });
  const visualPrompts = vi.fn(async (request: Parameters<StandardServices["content"]["visualPrompts"]>[0]) =>
    request.narrations.map(() => "river ".repeat(40).trim()));
  const generateVideo = vi.fn<StandardServices["assets"]["generateVideo"]>(async (request) => {
    const index = Number.parseInt(request.correlation_id.slice("correlation_".length, -2), 36);
    return { artifact: artifact(20 + index, "video"), path: `frames/${index}/visual.mp4`, probe: segmentProbe(5), size: 200 };
  });
  const style = buildResolvedStylePlan({ ...stylePlanInputFixture(), task_id: taskId,
    shots: [{ id: "dialogue", kind: "video", existing: false, locked: false }],
  }, stylePlanDigest);
  const services = { ...h.services, content: { ...h.services.content, visualPrompts }, assets: { ...h.services.assets, generateVideo },
    composition: { ...h.services.composition!, resolveStylePlan: async () => style,
      recordStyleExecution: async () => resourceRefSchema.parse({ schema_version: 1, id: `res_${"r".repeat(26)}`, task_id: taskId, digest: "c".repeat(64) }) },
  };
  const signal = new AbortController().signal;
  const planned = await planVisuals(context, services, signal);
  const initialized = await initializeStoryboard(planned, { clock: services.clock, taskId });
  await produceAssets(initialized, services, signal, h.runtime);
  expect(visualPrompts.mock.calls.map(([r]) => r.visual_intents)).toEqual([[{ shot_id: "cutaway", intent: cutaway }]]);
  expect(generateVideo.mock.calls[0]![0].prompt).toContain(dialogue);
  expect(generateVideo.mock.calls[0]![0].prompt).toContain("watercolor");
  expect(generateVideo.mock.calls[1]![0].prompt).toBe("river ".repeat(40).trim());
});

it("carries authenticated windmill visual intent to the actual Video request while the only spoken words stay fixed",async()=>{
 const {inheritPipelineVisualIntent}=await import("@onepix/application"),h=createHarness(),base=contextFixture({frameCount:1,category:"video"}),spoken="风车轻轻转。";
 const intent="单镜头定格卡通：蓝色小风车立在春日草地上，叶片在微风中缓慢转动，镜头轻轻向前推进；无可见文字。";
 const authoring=inheritPipelineVisualIntent({schema_version:1,narration:true,visual_kind:"video",output:{schema_version:1,width:720,height:1280,fps:{numerator:30,denominator:1},duration_frames:150,duration_tolerance_frames:0},shots:[{id:"windmill",visual_kind:"video",duration_frames:150}]},[{id:"windmill",intent,visual_requirement:{motion:"required",description:"定格卡通，蓝色风车，春日草地，叶片缓转，镜头轻推。"}}]);
 const context=standardContextSchema.parse({...base,input:{...base.input,text:spoken,authoring},narrations:[spoken],visual_prompts:[null],storyboard:null});
 const plannedText="定格卡通画面里，蓝色小风车立在春日柔软草地，叶片随微风缓缓转动，镜头平稳轻轻推进，全程没有可见文字。";
 const visualPrompts=vi.fn(async(request:Parameters<StandardServices["content"]["visualPrompts"]>[0])=>{expect(request.source_text).toBe(spoken);expect(request.narrations).toEqual([spoken]);expect(request.visual_intents).toEqual([{shot_id:"windmill",intent:authoring!.shots![0]!.visual_intent}]);return [plannedText];});
 const video=vi.fn<StandardServices["assets"]["generateVideo"]>(async()=>({artifact:artifact(20,"video"),path:"frames/0/visual.mp4" as const,probe:segmentProbe(5),size:200})),speech=vi.fn(h.services.assets.synthesizeSpeech);
 const services={...h.services,content:{...h.services.content,visualPrompts},assets:{...h.services.assets,generateVideo:video,synthesizeSpeech:speech}};
 const planned=await planVisuals(context,services,new AbortController().signal),initialized=await initializeStoryboard(planned,{clock:services.clock,taskId});
 const result=await produceAssets(initialized,services,new AbortController().signal,h.runtime);
 expect(video).toHaveBeenCalledOnce();expect(video.mock.calls[0]?.[0]).toMatchObject({prompt:plannedText,width:720,height:1280,minimum_duration_seconds:5});
 expect(speech).toHaveBeenCalledOnce();expect(speech.mock.calls[0]?.[0].text).toBe(spoken);expect(result.input.text).toBe(spoken);expect(result.storyboard!.frames[0]!.narration).toBe(spoken);
});

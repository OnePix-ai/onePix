import { describe, expect, it, vi } from "vitest";

import {
  createStandardInput,
  type PipelineStepRuntime,
} from "@onepix/application";
import {
  artifactRefSchema,
  templateBundleRefSchema,
  type ArtifactRef,
} from "@onepix/domain";
import {
  canonicalVideo,
  type MediaJob,
  type NormalizedProbe,
} from "@onepix/media";

import {
  produceAssets,
  standardContextSchema,
  type StandardCapabilityDescriptor,
  type StandardCapabilityResolveRequest,
  type StandardContextV1,
  type StandardServices,
} from "../src/index.js";

const taskId = "task_standard";
const otherTaskId = "task_other";
const template = templateBundleRefSchema.parse({
  digest: "a".repeat(64),
  id: "onepix.1080x1920.image-default",
  version: "1.0.0",
});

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
  selection: null,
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
        provider_id: "runninghub",
        workflow_id: "workflow.audio.reviewed",
      },
    }
    : { mode: "local" as const };
  const visual = category === "static"
    ? { max_prompt_words: 60, min_prompt_words: 30 }
    : {
      max_prompt_words: 60,
      min_prompt_words: 30,
      model_id: `${category}-reviewed`,
      provider_id: options.visualProvider ??
        (options.visualWorkflow ? "runninghub" : "replicate"),
      ...(options.visualWorkflow
        ? { workflow_id: `workflow.${category}.reviewed` }
        : {}),
    };
  const input = createStandardInput({
    execution: { runninghub_concurrency: options.concurrency ?? 3 },
    mode: "fixed",
    schema_version: 1,
    speech,
    split_mode: "line",
    text: Array.from({ length: frameCount }, (_, index) => `Narration ${index}`).join("\n"),
    visual,
  }, { defaultTemplate: template });
  const descriptor = {
    bundle: template,
    canvas: { height: 1920, width: 1080 },
    category,
    compatible_resource_fields: [],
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
        tts_workflow: options.speechWorkflow ? "workflow.audio.reviewed" : null,
        video_fps: 30,
        voice_id: "zh-CN-YunjianNeural",
      },
      frames: Array.from({ length: frameCount }, (_, index) => ({
        audio_path: null,
        composed_image_path: null,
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
  readonly collect?: StandardServices["assets"]["collectWorkflow"];
  readonly descriptor?: (
    request: StandardCapabilityResolveRequest,
  ) => StandardCapabilityDescriptor;
  readonly owner?: string;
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
  const renders: Parameters<StandardServices["assets"]["render"]>[0][] = [];
  const staticRenders: Parameters<StandardServices["assets"]["publishStatic"]>[0][] = [];
  const segmentJobs: Extract<MediaJob, { readonly kind: "segment" }>[] = [];
  const owner = options.owner ?? taskId;

  const services: StandardServices = {
    assets: {
      async cancelWorkflow(request) {
        cancellations.push(request);
        operations.push(`cancel:${frameIndex(request.request.parameters)}`);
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
        const index = Number(request.prompt.split(" ").at(-1));
        operations.push(`visual:${index}`);
        return {
          artifact: artifact(20 + index, "image", owner),
          path: `frames/${index}/visual.png`,
          size: 200 + index,
        };
      },
      async generateVideo(request) {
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
        const index = Number(request.text.split(" ").at(-1));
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
        return {
          artifact: artifact(40 + index, "video", owner),
          path: `frames/${index}/segment.mp4`,
          probe: segmentProbe(index === 0 ? 1.5 : 2.25),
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
      registered.set(key, value);
    },
    taskId,
  };

  return {
    cancellations,
    collections,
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

describe("Standard produce_assets", () => {
  it("produces ordered image frames, canonical segments, progress, and immutable context", async () => {
    const harness = createHarness();
    const result = await produceAssets(
      contextFixture(),
      harness.services,
      new AbortController().signal,
      harness.runtime,
    );

    expect(harness.resolveRequests).toEqual([
      { media_kind: "audio", registry_identity: null, selection: null },
      {
        media_kind: "image",
        registry_identity: null,
        selection: { model_id: "image-reviewed", provider_id: "replicate" },
      },
    ]);
    expect(harness.operations).toEqual([
      "speech:0",
      "visual:0",
      "render:0",
      "segment:0",
      "speech:1",
      "visual:1",
      "render:1",
      "segment:1",
    ]);
    expect(result.storyboard?.frames).toMatchObject([
      {
        audio_path: "frames/0/speech.wav",
        composed_image_path: "frames/0/composed.png",
        duration: 1.5,
        image_path: "frames/0/visual.png",
        video_path: null,
        video_segment_path: "frames/0/segment.mp4",
      },
      {
        audio_path: "frames/1/speech.wav",
        composed_image_path: "frames/1/composed.png",
        duration: 2.25,
        image_path: "frames/1/visual.png",
        video_path: null,
        video_segment_path: "frames/1/segment.mp4",
      },
    ]);
    expect(result.storyboard?.total_duration).toBe(3.75);
    expect(result.inventory.map(({ frame_index, operation }) => [
      frame_index,
      operation,
    ])).toEqual([
      [0, "speech"],
      [0, "visual"],
      [0, "composed"],
      [0, "segment"],
      [1, "speech"],
      [1, "visual"],
      [1, "composed"],
      [1, "segment"],
    ]);
    expect(harness.progress).toEqual(
      Array.from({ length: 10 }, (_, index) => (index + 1) / 10),
    );
    expect(result.progress).toEqual({ completed_work: 10, total_work: 10 });
    expect(harness.segmentJobs).toHaveLength(2);
    expect(harness.segmentJobs[0]).toMatchObject({
      audio_channels: 1,
      duration_ms: 1_000,
      kind: "segment",
      operation: "encode_segment",
      video: canonicalVideo,
    });
    expect(harness.renders[0]).toMatchObject({
      bundle: template,
      expected_canvas: { height: 1920, width: 1080 },
      parameters: {
        caption_color: "white",
        frame_index: 0,
        narration: "Narration 0",
        visual_path: "frames/0/visual.png",
      },
      purpose: "frame",
      resource_grants: {},
      task_id: taskId,
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.storyboard)).toBe(true);
    expect(Object.isFrozen(result.storyboard?.frames)).toBe(true);
    expect(Object.isFrozen(result.inventory)).toBe(true);
  });

  it.each([
    ["static", [], "publishStatic", 8],
    ["image", ["image"], "render", 10],
    ["video", ["video"], "render", 10],
  ] as const)(
    "routes %s templates through only their exact visual capability",
    async (category, visualKinds, renderMethod, totalWork) => {
      const harness = createHarness();
      const result = await produceAssets(
        contextFixture({ category }),
        harness.services,
        new AbortController().signal,
        harness.runtime,
      );

      expect(harness.resolveRequests.filter(({ media_kind }) =>
        media_kind !== "audio").map(({ media_kind }) => media_kind)).toEqual(visualKinds);
      expect(harness.staticRenders).toHaveLength(renderMethod === "publishStatic" ? 2 : 0);
      expect(harness.renders).toHaveLength(renderMethod === "render" ? 2 : 0);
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
        0, 0, 0, 0,
        1, 1, 1, 1,
        2, 2, 2, 2,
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
});

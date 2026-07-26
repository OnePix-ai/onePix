import { describe, expect, it, vi } from "vitest";

import {
  createStandardInput,
  type PipelineStepRuntime,
} from "@onepix/application";
import {
  artifactRefSchema,
  resourceRefSchema,
  templateBundleRefSchema,
  type ArtifactRef,
} from "@onepix/domain";
import {
  canonicalVideo,
  type MediaJob,
  type NormalizedProbe,
} from "@onepix/media";

import {
  createStandardDefinition,
  finalize,
  pipelineCheckpointSchema,
  PipelineRunner,
  postProduction,
  standardContextSchema,
  standardOutputSchema,
  type StandardContextV1,
  type StandardServices,
} from "../src/index.js";

const TASK_ID = "task_standard";
const OTHER_TASK_ID = "task_other";
const COMPLETED_AT = "2026-07-26T10:11:12.000Z";
const CREATED_AT = "2026-07-26T09:10:11.000Z";
const template = templateBundleRefSchema.parse({
  digest: "a".repeat(64),
  id: "onepix.1080x1920.image-default",
  version: "1.0.0",
});
const music = resourceRefSchema.parse({
  digest: "b".repeat(64),
  id: "res_00000000000000000000000001",
  schema_version: 1,
  task_id: TASK_ID,
});

function artifact(
  sequence: number,
  kind: "audio" | "image" | "video",
  taskId = TASK_ID,
): ArtifactRef {
  return artifactRefSchema.parse({
    digest: sequence.toString(16).padStart(64, "0"),
    id: `art_${sequence.toString(36).padStart(26, "0")}`,
    kind,
    schema_version: 1,
    task_id: taskId,
  });
}

function canonicalProbe(duration: number, channels: 1 | 2 = 1): NormalizedProbe {
  return {
    format: {
      duration,
      format_name: "mov,mp4,m4a,3gp,3g2,mj2",
    },
    streams: [
      {
        channels,
        codec_name: canonicalVideo.audioCodec,
        codec_type: "audio",
        sample_rate: canonicalVideo.audioRate,
      },
      {
        codec_name: "h264",
        codec_type: "video",
        height: 1920,
        pixel_format: canonicalVideo.pixelFormat,
        r_frame_rate: "30/1",
        width: 1080,
      },
    ],
  };
}

function producedContext(options: {
  readonly frameCount?: number;
  readonly mode?: "loop" | "none" | "truncate";
  readonly volume?: number;
} = {}): StandardContextV1 {
  const frameCount = options.frameCount ?? 2;
  const mode = options.mode ?? "loop";
  const input = createStandardInput({
    ...(mode === "none"
      ? {}
      : {
        bgm: {
          mode,
          music,
          volume: options.volume ?? 0.375,
        },
      }),
    mode: "fixed",
    schema_version: 1,
    split_mode: "line",
    text: Array.from(
      { length: frameCount },
      (_, index) => `Narration ${index}`,
    ).join("\n"),
  }, { defaultTemplate: template });
  const descriptor = {
    bundle: template,
    canvas: { height: 1920, width: 1080 },
    category: "static" as const,
    compatible_resource_fields: [],
    default_parameters: {},
    frame_template: "template.1080x1920.default",
    media_workflow: null,
    visual_prompt_prefix: "",
  };
  const frames = Array.from({ length: frameCount }, (_, index) => ({
    audio_path: `frames/${index}/speech.wav`,
    composed_image_path: `frames/${index}/composed.png`,
    created_at: CREATED_AT,
    duration: index + 1,
    image_path: null,
    image_prompt: null,
    index,
    media_type: null,
    narration: `Narration ${index}`,
    video_path: null,
    video_segment_path: `frames/${index}/segment.mp4`,
  }));
  return standardContextSchema.parse({
    final_probe: null,
    final_video: null,
    input,
    inventory: frames.flatMap((frame) => [
      {
        artifact: artifact(10 + frame.index, "audio"),
        frame_index: frame.index,
        operation: "speech",
        path: frame.audio_path,
        size_bytes: 100 + frame.index,
      },
      {
        artifact: artifact(20 + frame.index, "image"),
        frame_index: frame.index,
        operation: "composed",
        path: frame.composed_image_path,
        size_bytes: 200 + frame.index,
      },
      {
        artifact: artifact(30 + frame.index, "video"),
        frame_index: frame.index,
        operation: "segment",
        path: frame.video_segment_path,
        size_bytes: 300 + frame.index,
      },
    ]),
    narrations: frames.map(({ narration }) => narration),
    progress: {
      completed_work: frameCount * 4,
      total_work: frameCount * 4,
    },
    schema_version: 1,
    storyboard: {
      config: {
        api_video_params: {},
        frame_template: descriptor.frame_template,
        max_image_prompt_words: 60,
        max_narration_words: 0,
        media_height: 1920,
        media_width: 1080,
        media_workflow: null,
        min_image_prompt_words: 30,
        min_narration_words: 0,
        n_storyboard: frameCount,
        ref_audio: null,
        task_id: TASK_ID,
        template_params: null,
        tts_inference_mode: "local",
        tts_speed: 1.2,
        tts_workflow: null,
        video_fps: 30,
        voice_id: "zh-CN-YunjianNeural",
      },
      frames,
      title: "Task 7",
      total_duration: frames.reduce(
        (total, frame) => total + frame.duration,
        0,
      ),
    },
    task_id: TASK_ID,
    template: descriptor,
    template_category: "static",
    title: "Task 7",
    visual_prompts: frames.map(() => null),
    warnings: [],
    workspace_path: `workspaces/${TASK_ID}`,
  });
}

function publication(
  job: Extract<MediaJob, { readonly kind: "concat" | "mixBgm" }>,
  probe: NormalizedProbe,
  size: number,
) {
  return {
    artifact: artifactRefSchema.parse({
      ...job.output,
      digest: job.kind === "concat" ? "c".repeat(64) : "d".repeat(64),
    }),
    path: `media/${job.output.id}.mp4`,
    probe,
    size,
  };
}

interface HarnessOptions {
  readonly concatResult?: (
    job: Extract<MediaJob, { readonly kind: "concat" }>,
  ) => unknown;
  readonly finalProbe?: NormalizedProbe | Error;
  readonly finalResult?: (
    job: Extract<MediaJob, { readonly kind: "mixBgm" }>,
  ) => unknown;
}

function createHarness(
  context: StandardContextV1,
  options: HarnessOptions = {},
) {
  const concat: Extract<MediaJob, { readonly kind: "concat" }>[] = [];
  const bgm: Extract<MediaJob, { readonly kind: "mixBgm" }>[] = [];
  const probes: ArtifactRef[] = [];
  const progress: number[] = [];
  const segmentProbes = new Map(
    context.storyboard!.frames.map((frame) => [
      context.inventory.find((item) =>
        item.operation === "segment" && item.frame_index === frame.index
      )!.artifact.id,
      canonicalProbe(frame.duration),
    ]),
  );
  const unused = async (): Promise<never> => {
    throw new Error("Unexpected service call");
  };
  const services = {
    assets: {
      cancelWorkflow: unused,
      collectWorkflow: unused,
      generateImage: unused,
      generateVideo: unused,
      publishStatic: unused,
      render: unused,
      submitWorkflow: unused,
      synthesizeSpeech: unused,
    },
    capabilities: { resolve: unused },
    clock: { now: () => new Date(COMPLETED_AT) },
    content: {
      narrations: unused,
      title: unused,
      visualPrompts: unused,
    },
    media: {
      async concat(job) {
        concat.push(job);
        if (options.concatResult !== undefined) {
          return options.concatResult(job) as never;
        }
        return publication(
          job,
          canonicalProbe(job.duration_ms / 1_000, job.audio_channels),
          900,
        );
      },
      async mixBgm(job) {
        bgm.push(job);
        if (options.finalResult !== undefined) {
          return options.finalResult(job) as never;
        }
        return publication(
          job,
          canonicalProbe(job.timeline_ms / 1_000, job.audio_channels),
          1_200,
        );
      },
      async probe(ref) {
        if (!("kind" in ref) || ref.kind !== "video") {
          throw new Error("Unexpected probe ref");
        }
        probes.push(ref);
        const segmentProbe = segmentProbes.get(ref.id);
        if (segmentProbe !== undefined) return segmentProbe;
        if (options.finalProbe instanceof Error) throw options.finalProbe;
        return options.finalProbe ??
          canonicalProbe(
            context.storyboard!.frames.reduce(
              (total, frame) => total + frame.duration,
              0,
            ),
            context.input.bgm.mode === "none" ? 1 : 2,
          );
      },
      segment: unused,
    },
    persistence: {
      saveMetadata: async () => undefined,
      saveStoryboard: async () => undefined,
    },
    templates: { describe: unused },
    workspace: { prepare: unused },
  } satisfies StandardServices;
  const runtime: PipelineStepRuntime = {
    emitProgress: async (value) => {
      progress.push(value);
    },
    externalTaskRef: () => undefined,
    registerExternalTaskRef: async () => undefined,
    taskId: TASK_ID,
  };
  return { bgm, concat, probes, progress, runtime, services };
}

async function runPostProduction(
  context: StandardContextV1,
  options: HarnessOptions = {},
) {
  const harness = createHarness(context, options);
  const result = await postProduction(
    context,
    harness.services,
    new AbortController().signal,
    harness.runtime,
  );
  return { ...harness, result };
}

describe("Standard post_production", () => {
  it.each([
    ["none", "preserve_video_audio"],
    ["truncate", "mix_once_apad_trim"],
    ["loop", "mix_loop_trim"],
  ] as const)("uses exact %s BGM policy", async (mode, operation) => {
    const context = producedContext({ mode });
    const fixture = await runPostProduction(context);

    expect(fixture.bgm[0]).toMatchObject({
      music_volume: mode === "none" ? 0 : 0.375,
      operation,
    });
    expect(fixture.result.final_video?.task_id).toBe(TASK_ID);
    expect(
      fixture.result.final_probe?.streams
        .map(({ codec_type }) => codec_type)
        .sort(),
    ).toEqual(["audio", "video"]);
    expect(context.final_video).toBeNull();
    expect(Object.isFrozen(fixture.result)).toBe(true);
  });

  it("uses Storyboard frame index order and the exact one-segment concat policy", async () => {
    const fixture = await runPostProduction(producedContext({ frameCount: 1 }));

    expect(fixture.concat[0]?.segments.map(({ artifact }) => artifact.id))
      .toEqual(["art_0000000000000000000000000u"]);
    expect(fixture.concat[0]).toMatchObject({
      duration_ms: 1_000,
      operation: "copy_canonical_segment",
    });
    expect(fixture.probes.map(({ id }) => id)).toEqual([
      "art_0000000000000000000000000u",
      fixture.result.final_video?.id,
    ]);
    expect(fixture.progress).toEqual([0.25, 0.5, 0.75, 1]);
  });

  it("records concat and final refs only after publication and mandatory final re-probe", async () => {
    const context = producedContext();
    const storageError = new Error(
      "disk full at /private/tasks bearer secret-token",
    );
    const harness = createHarness(context, { finalProbe: storageError });

    await expect(postProduction(
      context,
      harness.services,
      new AbortController().signal,
      harness.runtime,
    )).rejects.toEqual({
      code: "WORKFLOW_FAILED",
      message: "Standard post-production failed",
      retryable: false,
    });
    expect(context.final_video).toBeNull();
    expect(context.final_probe).toBeNull();
    expect(context.inventory.some(({ operation }) =>
      operation === "concat" || operation === "final"
    )).toBe(false);
    expect(JSON.stringify(context)).not.toContain(storageError.message);
  });

  it.each([
    ["foreign owner", { task_id: OTHER_TASK_ID }],
    ["wrong id", { id: "art_000000000000000000000000zz" }],
  ])("rejects an untrusted final publication with %s", async (_label, patch) => {
    const context = producedContext();
    await expect(runPostProduction(context, {
      finalResult: (job) => ({
        ...publication(job, canonicalProbe(3, 2), 1_200),
        artifact: artifactRefSchema.parse({
          ...publication(job, canonicalProbe(3, 2), 1_200).artifact,
          ...patch,
        }),
      }),
    })).rejects.toEqual({
      code: "WORKFLOW_FAILED",
      message: "Standard post-production failed",
      retryable: false,
    });
  });
});

describe("Standard finalize", () => {
  it.each([
    [false, false, []],
    [true, false, ["metadata"]],
    [false, true, ["storyboard"]],
    [true, true, ["metadata", "storyboard"]],
  ] as const)(
    "preserves final success when metadata failure=%s and Storyboard failure=%s",
    async (metadataFails, storyboardFails, warningTargets) => {
      const post = await runPostProduction(producedContext());
      const writes: string[] = [];
      const metadata = vi.fn(async () => {
        writes.push("metadata");
        if (metadataFails) {
          throw new Error(
            "metadata disk full /private/tasks bearer metadata-secret",
          );
        }
      });
      const storyboard = vi.fn(async () => {
        writes.push("storyboard");
        if (storyboardFails) {
          throw new Error(
            "storyboard disk full C:\\private\\tasks storyboard-secret",
          );
        }
      });
      const services: StandardServices = {
        ...post.services,
        persistence: {
          saveMetadata: metadata,
          saveStoryboard: storyboard,
        },
      };
      const outputContext = await finalize(
        post.result,
        services,
        new AbortController().signal,
        { clock: { now: () => new Date(COMPLETED_AT) }, taskId: TASK_ID },
      );
      const output = await createStandardDefinition().buildResult(outputContext);

      expect(writes).toEqual(["metadata", "storyboard"]);
      expect(output.warnings.map(({ target }) => target))
        .toEqual(warningTargets);
      expect(output.final_video).toEqual(post.result.final_video);
      expect(output).toMatchObject({
        duration_seconds: 3,
        frame_count: 2,
        media_summary: post.result.final_probe,
        size_bytes: 1_200,
      });
      expect(output.storyboard).toMatchObject({
        completed_at: COMPLETED_AT,
        content_metadata: {
          author: null,
          cover_url: null,
          genre: null,
          publication_year: null,
          subtitle: null,
          summary: null,
          title: "Task 7",
        },
        final_video_path: `media/${post.result.final_video!.id}.mp4`,
        total_duration: 3,
      });
      expect(metadata).toHaveBeenCalledOnce();
      expect(storyboard).toHaveBeenCalledOnce();
      const serialized = JSON.stringify({
        output,
        progress: post.progress,
      });
      expect(serialized).not.toContain("disk full");
      expect(serialized).not.toContain("private");
      expect(serialized).not.toContain("secret");
    },
  );

  it("emits the exact deterministic warning records when both writes fail", async () => {
    const post = await runPostProduction(producedContext());
    const services: StandardServices = {
      ...post.services,
      persistence: {
        saveMetadata: async () => {
          throw new Error("raw metadata storage error");
        },
        saveStoryboard: async () => {
          throw new Error("raw storyboard storage error");
        },
      },
    };

    const context = await finalize(
      post.result,
      services,
      new AbortController().signal,
      { clock: { now: () => new Date(COMPLETED_AT) }, taskId: TASK_ID },
    );
    const output = await createStandardDefinition().buildResult(context);

    expect(output.warnings).toEqual([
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
    expect(output.final_video).toEqual(post.result.final_video);
    expect(JSON.stringify(output)).not.toContain("raw ");
  });

  it("keeps raw persistence errors out of terminal events and traces", async () => {
    const post = await runPostProduction(producedContext());
    const events: unknown[] = [];
    const traces: unknown[] = [];
    const checkpoint = pipelineCheckpointSchema.parse({
      completed_stage: "post_production",
      context: post.result,
      external_task_refs: {},
      next_stage: "finalize",
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      request_sha256: "e".repeat(64),
      schema_version: 1,
      task_id: TASK_ID,
      updated_at: COMPLETED_AT,
    });
    const runner = new PipelineRunner({
      checkpointStore: {
        load: async () => checkpoint,
        remove: async () => undefined,
        save: async () => undefined,
      },
      clock: { now: () => new Date(COMPLETED_AT) },
      pipelineEventSink: {
        emit: async (event) => {
          events.push(event);
        },
      },
      requestHasher: {
        hash: async () => "f".repeat(64),
      },
      sleeper: {
        sleep: async () => undefined,
      },
      traceSink: {
        emit: async (event) => {
          traces.push(event);
        },
      },
    });
    const result = await runner.resume({
      definition: createStandardDefinition(),
      services: {
        ...post.services,
        persistence: {
          saveMetadata: async () => {
            throw new Error("raw metadata token at /private/metadata");
          },
          saveStoryboard: async () => {
            throw new Error("raw storyboard token at C:\\private\\storyboard");
          },
        },
      },
      signal: new AbortController().signal,
      taskId: TASK_ID,
    });

    const output = standardOutputSchema.parse(result.output);
    expect(output.warnings.map(({ target }) => target))
      .toEqual(["metadata", "storyboard"]);
    const serialized = JSON.stringify({ events, traces });
    expect(serialized).not.toContain("raw ");
    expect(serialized).not.toContain("private");
    expect(serialized).not.toContain("token");
    expect(events.at(-1)).toMatchObject({
      output: { final_video: post.result.final_video },
      type: "pipeline.completed",
    });
  });
});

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
const PROVIDER_TRACE = Object.freeze({
  provider_snapshot_id: `provider_snapshot_${"b".repeat(64)}` as const,
  provider_snapshot_sha256: "b".repeat(64),
});
const finalizedStateFailure = {
  code: "WORKFLOW_FAILED",
  message: "Standard finalized state is invalid",
  retryable: false,
} as const;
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

function artifactWithId(
  id: string,
  kind: "audio" | "image" | "video",
  sequence: number,
): ArtifactRef {
  return artifactRefSchema.parse({
    digest: sequence.toString(16).padStart(64, "0"),
    id,
    kind,
    schema_version: 1,
    task_id: TASK_ID,
  });
}

function frameArtifactId(
  frameIndex: number,
  operation: "segment",
): string {
  const code = operation === "segment" ? "sg" : operation;
  return `art_${frameIndex.toString(36).padStart(24, "0")}${code}`;
}

function finalArtifactId(
  operation: "concat" | "final",
  attempt = 0,
): string {
  const code = operation === "concat" ? "cc" : "fn";
  return `art_${attempt.toString(36).padStart(24, "0")}${code}`;
}

function finalArtifactPath(
  operation: "concat" | "final",
  attempt = 0,
): string {
  return `media/${finalArtifactId(operation, attempt)}.mp4`;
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
  readonly category?: "image" | "static" | "video";
  readonly frameCount?: number;
  readonly mode?: "loop" | "none" | "truncate";
  readonly occupiedArtifactIds?: readonly string[];
  readonly occupiedArtifactPaths?: readonly string[];
  readonly volume?: number;
} = {}): StandardContextV1 {
  const category = options.category ?? "static";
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
    schema_version: 2,
    speech: {
      mode: "direct",
      selection: {
        model_id: "speech-reviewed",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "speech-provider",
      },
    },
    split_mode: "line",
    text: Array.from(
      { length: frameCount },
      (_, index) => `Narration ${index}`,
    ).join("\n"),
    text_selection: {
      model_id: "text-reviewed",
      profile_id: "provider_profile_01j00000000000000000000001",
      provider_id: "text-provider",
    },
    visual: {
      max_prompt_words: 60,
      min_prompt_words: 30,
      model_id: `${category}-reviewed`,
      profile_id: "provider_profile_01j00000000000000000000002",
      provider_id: "replicate",
    },
  }, { defaultTemplate: template });
  const descriptor = {
    bundle: template,
    canvas: { height: 1920, width: 1080 },
    category,
    compatible_resource_fields: [],
    default_parameters: {},
    frame_template: "template.1080x1920.default",
    media_workflow: category === "static"
      ? null
      : `workflow.${category}.default`,
    visual_prompt_prefix: "",
  };
  let occupiedPathIndex = 0;
  const upstreamPath = (fallback: string) => {
    const occupiedPath = options.occupiedArtifactPaths?.[occupiedPathIndex];
    occupiedPathIndex += 1;
    return occupiedPath ?? fallback;
  };
  const frames = Array.from({ length: frameCount }, (_, index) => {
    const audioPath = upstreamPath(`frames/${index}/speech.wav`);
    const visualPath = category === "static"
      ? null
      : upstreamPath(
        `frames/${index}/visual.${category === "image" ? "png" : "mp4"}`,
      );
    const composedPath = upstreamPath(`frames/${index}/composed.png`);
    return {
      audio_path: audioPath,
      composed_image_path: composedPath,
      created_at: CREATED_AT,
      duration: index + 1,
      image_path: category === "image" ? visualPath : null,
      image_prompt: category === "static" ? null : `Visual ${index}`,
      index,
      media_type: category === "static" ? null : category,
      narration: `Narration ${index}`,
      video_path: category === "video" ? visualPath : null,
      video_segment_path: `frames/${index}/segment.mp4`,
    };
  });
  let occupiedIndex = 0;
  const upstreamArtifact = (
    sequence: number,
    kind: "audio" | "image" | "video",
  ) => {
    const occupiedId = options.occupiedArtifactIds?.[occupiedIndex];
    const uniqueSequence = 1_000 + occupiedIndex;
    const uniqueId =
      `art_${occupiedIndex.toString(36).padStart(24, "0")}up`;
    occupiedIndex += 1;
    return occupiedId === undefined
      ? artifactWithId(uniqueId, kind, uniqueSequence)
      : artifactWithId(occupiedId, kind, sequence);
  };
  return standardContextSchema.parse({
    final_probe: null,
    final_video: null,
    input,
    inventory: frames.flatMap((frame) => [
      {
        artifact: upstreamArtifact(10 + frame.index, "audio"),
        frame_index: frame.index,
        operation: "speech",
        path: frame.audio_path,
        size_bytes: 100 + frame.index,
      },
      ...(category === "static"
        ? []
        : [{
          artifact: upstreamArtifact(
            15 + frame.index,
            category,
          ),
          frame_index: frame.index,
          operation: "visual" as const,
          path: category === "image" ? frame.image_path! : frame.video_path!,
          size_bytes: 150 + frame.index,
        }]),
      {
        artifact: upstreamArtifact(20 + frame.index, "image"),
        frame_index: frame.index,
        operation: "composed",
        path: frame.composed_image_path,
        size_bytes: 200 + frame.index,
      },
      {
        artifact: artifactWithId(
          frameArtifactId(frame.index, "segment"),
          "video",
          30 + frame.index,
        ),
        frame_index: frame.index,
        operation: "segment",
        path: frame.video_segment_path,
        size_bytes: 300 + frame.index,
      },
    ]),
    narrations: frames.map(({ narration }) => narration),
    progress: {
      completed_work: frameCount * (category === "static" ? 4 : 5),
      total_work: frameCount * (category === "static" ? 4 : 5),
    },
    provider_snapshot: PROVIDER_TRACE,
    schema_version: 1,
    storyboard: {
      config: {
        api_video_params: {},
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
        task_id: TASK_ID,
        template_params: null,
        tts_inference_mode: "direct",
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
    template_category: category,
    title: "Task 7",
    visual_prompts: frames.map(({ image_prompt }) => image_prompt),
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

function withContextState(
  context: StandardContextV1,
  overrides: Readonly<Record<string, unknown>>,
): StandardContextV1 {
  return standardContextSchema.parse({ ...context, ...overrides });
}

function withStoryboardState(
  context: StandardContextV1,
  overrides: Readonly<Record<string, unknown>>,
): StandardContextV1 {
  return standardContextSchema.parse({
    ...context,
    storyboard: { ...context.storyboard, ...overrides },
  });
}

async function expectPostPreconditionFailure(
  context: StandardContextV1,
): Promise<void> {
  const harness = createHarness(context);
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
  expect({
    bgm: harness.bgm.length,
    concat: harness.concat.length,
    probes: harness.probes.length,
    progress: harness.progress.length,
  }).toEqual({ bgm: 0, concat: 0, probes: 0, progress: 0 });
}

async function expectFinalizePreconditionFailure(
  context: StandardContextV1,
): Promise<void> {
  const harness = createHarness(producedContext());
  const saveMetadata = vi.fn(async () => undefined);
  const saveStoryboard = vi.fn(async () => undefined);
  const services: StandardServices = {
    ...harness.services,
    persistence: { saveMetadata, saveStoryboard },
  };
  await expect(finalize(
    context,
    services,
    new AbortController().signal,
    { clock: services.clock, taskId: TASK_ID },
  )).rejects.toEqual({
    code: "WORKFLOW_FAILED",
    message: "Standard finalization failed",
    retryable: false,
  });
  expect(saveMetadata).not.toHaveBeenCalled();
  expect(saveStoryboard).not.toHaveBeenCalled();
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
      .toEqual([frameArtifactId(0, "segment")]);
    expect(fixture.concat[0]).toMatchObject({
      duration_ms: 1_000,
      operation: "copy_canonical_segment",
    });
    expect(fixture.probes.map(({ id }) => id)).toEqual([
      frameArtifactId(0, "segment"),
      fixture.result.final_video?.id,
    ]);
    expect(fixture.progress).toEqual([0.25, 0.5, 0.75, 1]);
  });

  it("accepts the exact dynamic Task 6 inventory shape", async () => {
    const fixture = await runPostProduction(producedContext({
      category: "video",
      frameCount: 1,
    }));

    expect(fixture.result.inventory.map(({ operation }) => operation)).toEqual([
      "speech",
      "visual",
      "composed",
      "segment",
      "concat",
      "final",
    ]);
  });

  it.each([
    [
      "segment-only inventory",
      (context: StandardContextV1) =>
        withContextState(context, {
          inventory: context.inventory.filter(({ operation }) =>
            operation === "segment"
          ),
        }),
    ],
    [
      "non-deterministic segment identity",
      (context: StandardContextV1) =>
        withContextState(context, {
          inventory: context.inventory.map((item) =>
            item.operation === "segment" && item.frame_index === 0
              ? { ...item, artifact: artifact(99, "video") }
              : item
          ),
        }),
    ],
    [
      "speech path mismatch",
      (context: StandardContextV1) =>
        withContextState(context, {
          inventory: context.inventory.map((item) =>
            item.operation === "speech" && item.frame_index === 0
              ? { ...item, path: "frames/0/not-speech.wav" }
              : item
          ),
        }),
    ],
    [
      "Storyboard duration mismatch",
      (context: StandardContextV1) =>
        withStoryboardState(context, {
          total_duration: context.storyboard!.total_duration + 1,
        }),
    ],
    [
      "Task 6 progress mismatch",
      (context: StandardContextV1) =>
        withContextState(context, {
          progress: {
            completed_work: context.progress.total_work + 1,
            total_work: context.progress.total_work + 1,
          },
        }),
    ],
    [
      "frame narration mismatch",
      (context: StandardContextV1) =>
        withStoryboardState(context, {
          frames: context.storyboard!.frames.map((frame, index) =>
            index === 0 ? { ...frame, narration: "Tampered narration" } : frame
          ),
        }),
    ],
    [
      "frame media category mismatch",
      (context: StandardContextV1) =>
        withStoryboardState(context, {
          frames: context.storyboard!.frames.map((frame, index) =>
            index === 0 ? { ...frame, media_type: "image" } : frame
          ),
        }),
    ],
    [
      "future persistence warning",
      (context: StandardContextV1) =>
        withContextState(context, {
          warnings: [{
            code: "PERSISTENCE_WARNING",
            message: "Task metadata could not be saved",
            retryable: true,
            target: "metadata",
          }],
        }),
    ],
    [
      "Storyboard config mismatch",
      (context: StandardContextV1) =>
        withStoryboardState(context, {
          config: {
            ...context.storyboard!.config,
            video_fps: context.storyboard!.config.video_fps + 1,
          },
        }),
    ],
  ])("rejects malformed Task 6 handoff: %s", async (_label, mutate) => {
    await expectPostPreconditionFailure(mutate(producedContext()));
  });

  it("rejects a dynamic Task 6 handoff missing its visual operation", async () => {
    const context = producedContext({ category: "image" });
    await expectPostPreconditionFailure(withContextState(context, {
      inventory: context.inventory.filter(({ operation }) =>
        operation !== "visual"
      ),
    }));
  });

  it("rejects extra or misordered Task 6 inventory before media side effects", async () => {
    const context = producedContext();
    const extra = {
      ...context,
      inventory: [
        ...context.inventory,
        {
          ...context.inventory[0]!,
          artifact: artifact(88, "audio"),
          frame_index: 2,
          path: "frames/2/speech.wav",
        },
      ],
    } as StandardContextV1;
    const misordered = {
      ...context,
      inventory: [
        context.inventory[1]!,
        context.inventory[0]!,
        ...context.inventory.slice(2),
      ],
    } as StandardContextV1;

    await expectPostPreconditionFailure(extra);
    await expectPostPreconditionFailure(misordered);
  });

  it.each([
    ["concat", [finalArtifactId("concat")]],
    ["final", [finalArtifactId("final")]],
    ["both", [finalArtifactId("concat"), finalArtifactId("final")]],
  ] as const)(
    "allocates deterministic collision-free outputs when %s reserved ID is occupied",
    async (_label, occupiedArtifactIds) => {
      const fixture = await runPostProduction(producedContext({
        occupiedArtifactIds,
      }));
      const concatId = fixture.concat[0]!.output.id;
      const finalId = fixture.bgm[0]!.output.id;

      expect(concatId).toBe(
        occupiedArtifactIds.includes(finalArtifactId("concat"))
          ? finalArtifactId("concat", 1)
          : finalArtifactId("concat"),
      );
      expect(finalId).toBe(
        occupiedArtifactIds.includes(finalArtifactId("final"))
          ? finalArtifactId("final", 1)
          : finalArtifactId("final"),
      );
      expect(new Set([
        ...fixture.result.inventory.map(({ artifact }) => artifact.id),
      ]).size).toBe(fixture.result.inventory.length);
      expect(fixture.result.inventory.slice(-2).map(({ path }) => path)).toEqual([
        `media/${concatId}.mp4`,
        `media/${finalId}.mp4`,
      ]);
    },
  );

  it.each([
    ["concat", [finalArtifactPath("concat")]],
    ["final", [finalArtifactPath("final")]],
    [
      "both",
      [finalArtifactPath("concat"), finalArtifactPath("final")],
    ],
  ] as const)(
    "allocates deterministic collision-free outputs when %s reserved path is occupied",
    async (_label, occupiedArtifactPaths) => {
      const context = producedContext({ occupiedArtifactPaths });
      expect(
        context.inventory
          .filter(({ path }) => occupiedArtifactPaths.includes(path))
          .every(({ artifact }) =>
            ![
              finalArtifactId("concat"),
              finalArtifactId("final"),
            ].includes(artifact.id)
          ),
      ).toBe(true);

      const fixture = await runPostProduction(context);
      const concatId = fixture.concat[0]!.output.id;
      const finalId = fixture.bgm[0]!.output.id;

      expect(concatId).toBe(
        occupiedArtifactPaths.includes(finalArtifactPath("concat"))
          ? finalArtifactId("concat", 1)
          : finalArtifactId("concat"),
      );
      expect(finalId).toBe(
        occupiedArtifactPaths.includes(finalArtifactPath("final"))
          ? finalArtifactId("final", 1)
          : finalArtifactId("final"),
      );
      expect(fixture.result.inventory.slice(-2).map(({ path }) => path)).toEqual([
        `media/${concatId}.mp4`,
        `media/${finalId}.mp4`,
      ]);
    },
  );

  it("fails before media side effects when bounded output ID allocation is exhausted", async () => {
    const occupiedArtifactIds = Array.from(
      { length: 64 },
      (_, attempt) => finalArtifactId("concat", attempt),
    );
    await expectPostPreconditionFailure(producedContext({
      frameCount: 32,
      occupiedArtifactIds,
    }));
  });

  it("fails before media side effects when concat candidate paths are exhausted", async () => {
    const occupiedArtifactPaths = Array.from(
      { length: 64 },
      (_, attempt) => finalArtifactPath("concat", attempt),
    );
    await expectPostPreconditionFailure(producedContext({
      frameCount: 32,
      occupiedArtifactPaths,
    }));
  });

  it("fails before media side effects when final candidate IDs are exhausted after concat allocation", async () => {
    const occupiedArtifactIds = Array.from(
      { length: 64 },
      (_, attempt) => finalArtifactId("final", attempt),
    );
    const context = producedContext({
      frameCount: 32,
      occupiedArtifactIds,
    });
    expect(context.inventory.some(({ artifact }) =>
      artifact.id === finalArtifactId("concat")
    )).toBe(false);
    expect(context.inventory.some(({ path }) =>
      path === finalArtifactPath("concat")
    )).toBe(false);

    await expectPostPreconditionFailure(context);
  });

  it("fails before media side effects when final candidate paths are exhausted after concat allocation", async () => {
    const occupiedArtifactPaths = Array.from(
      { length: 64 },
      (_, attempt) => finalArtifactPath("final", attempt),
    );
    const context = producedContext({
      frameCount: 32,
      occupiedArtifactPaths,
    });
    expect(context.inventory.some(({ artifact }) =>
      artifact.id === finalArtifactId("concat")
    )).toBe(false);
    expect(context.inventory.some(({ path }) =>
      path === finalArtifactPath("concat")
    )).toBe(false);

    await expectPostPreconditionFailure(context);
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

  it.each([
    [
      "concat path",
      {
        concatResult: (job: Extract<MediaJob, { readonly kind: "concat" }>) => ({
          ...publication(job, canonicalProbe(3), 900),
          path: "media/tampered-concat.mp4",
        }),
      },
    ],
    [
      "final path",
      {
        finalResult: (job: Extract<MediaJob, { readonly kind: "mixBgm" }>) => ({
          ...publication(job, canonicalProbe(3, 2), 1_200),
          path: "media/tampered-final.mp4",
        }),
      },
    ],
  ])("rejects an untrusted publication with a tampered %s", async (_label, options) => {
    await expect(runPostProduction(producedContext(), options)).rejects.toEqual({
      code: "WORKFLOW_FAILED",
      message: "Standard post-production failed",
      retryable: false,
    });
  });
});

describe("Standard finalize", () => {
  it.each([
    [
      "concat identity",
      (context: StandardContextV1) =>
        withContextState(context, {
          inventory: context.inventory.map((item) =>
            item.operation === "concat"
              ? { ...item, artifact: artifact(70, "video") }
              : item
          ),
        }),
    ],
    [
      "concat path",
      (context: StandardContextV1) =>
        withContextState(context, {
          inventory: context.inventory.map((item) =>
            item.operation === "concat"
              ? { ...item, path: "media/tampered-concat.mp4" }
              : item
          ),
        }),
    ],
    [
      "final relative path",
      (context: StandardContextV1) =>
        withContextState(context, {
          inventory: context.inventory.map((item) =>
            item.operation === "final"
              ? { ...item, path: "media/tampered-final.mp4" }
              : item
          ),
        }),
    ],
    [
      "Task 6 inventory prefix",
      (context: StandardContextV1) =>
        withContextState(context, {
          inventory: context.inventory.filter(({ operation }) =>
            operation !== "composed"
          ),
        }),
    ],
    [
      "final publication size",
      (context: StandardContextV1) =>
        withContextState(context, {
          inventory: context.inventory.map((item) =>
            item.operation === "final" ? { ...item, size_bytes: 0 } : item
          ),
        }),
    ],
    [
      "final probe timeline",
      (context: StandardContextV1) =>
        withContextState(context, {
          final_probe: canonicalProbe(4, 2),
        }),
    ],
    [
      "final probe channels",
      (context: StandardContextV1) =>
        withContextState(context, {
          final_probe: canonicalProbe(3, 1),
        }),
    ],
    [
      "post-production progress",
      (context: StandardContextV1) =>
        withContextState(context, {
          progress: { completed_work: 99, total_work: 99 },
        }),
    ],
    [
      "full final artifact identity",
      (context: StandardContextV1) =>
        withContextState(context, {
          final_video: {
            ...context.final_video!,
            digest: "e".repeat(64),
          },
        }),
    ],
  ])("rejects a malformed post-produced checkpoint: %s", async (_label, mutate) => {
    const post = await runPostProduction(producedContext());
    await expectFinalizePreconditionFailure(mutate(post.result));
  });

  it("buildResult rejects an output-shaped object instead of parsing it as context", async () => {
    const post = await runPostProduction(producedContext());
    const finalized = await finalize(
      post.result,
      post.services,
      new AbortController().signal,
      { clock: post.services.clock, taskId: TASK_ID },
    );
    const definition = createStandardDefinition();
    const output = standardOutputSchema.parse(
      await definition.buildResult(finalized),
    );

    await expect(definition.buildResult(output as never)).rejects.toEqual(
      finalizedStateFailure,
    );
  });

  it.each([
    [
      "completed final path",
      (context: StandardContextV1) =>
        withStoryboardState(context, {
          final_video_path: "media/tampered-output.mp4",
        }),
    ],
    [
      "completed duration evidence",
      (context: StandardContextV1) =>
        withStoryboardState(context, {
          total_duration: context.storyboard!.total_duration + 1,
        }),
    ],
    [
      "completed warning record",
      (context: StandardContextV1) =>
        withContextState(context, {
          warnings: [{
            code: "PERSISTENCE_WARNING",
            message: "Task metadata could not be saved",
            retryable: false,
            target: "metadata",
          }],
        }),
    ],
  ])("buildResult rejects malformed finalized state: %s", async (_label, mutate) => {
    const post = await runPostProduction(producedContext());
    const finalized = await finalize(
      post.result,
      post.services,
      new AbortController().signal,
      { clock: post.services.clock, taskId: TASK_ID },
    );

    await expect(
      createStandardDefinition().buildResult(mutate(finalized)),
    ).rejects.toEqual(finalizedStateFailure);
  });

  it("merges Provider snapshot trace into metadata config without replacing storyboard config", async () => {
    const post = await runPostProduction(producedContext());
    const metadata = vi.fn(async (
      _taskId: string,
      _value: unknown,
      _signal: AbortSignal,
    ) => undefined);
    const services: StandardServices = {
      ...post.services,
      persistence: {
        saveMetadata: metadata,
        saveStoryboard: async () => undefined,
      },
    };

    await finalize(
      post.result,
      services,
      new AbortController().signal,
      { clock: { now: () => new Date(COMPLETED_AT) }, taskId: TASK_ID },
    );

    expect(metadata).toHaveBeenCalledOnce();
    expect(metadata.mock.calls[0]?.[1]).toMatchObject({
      config: {
        ...post.result.storyboard!.config,
        ...PROVIDER_TRACE,
      },
    });
  });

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
      definition: createStandardDefinition({
        provider_snapshot: PROVIDER_TRACE,
      }),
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

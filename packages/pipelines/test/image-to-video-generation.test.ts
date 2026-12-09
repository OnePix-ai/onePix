import {
  createImageToVideoInput,
  type PipelineStepRuntime,
} from "@onepix/application";
import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";
import {
  createImageToVideoDefinition,
  createImageToVideoIntendedVideo,
  finalizeImageToVideo,
  generateImageToVideo,
  imageToVideoFinalizationFailure,
  imageToVideoGenerationStateFailure,
  imageToVideoPlanningStateFailure,
  imageToVideoPublicationStateFailure,
  verifyAndPublishImageToVideo,
  type ImageToVideoGenerationRequest,
  type ImageToVideoPublicationRequest,
} from "@onepix/pipelines";
import { describe, expect, it, vi } from "vitest";

const TASK_ID = "task_image_to_video_generation";
const FIRST_IMAGE = resource(1);
const IGNORED_IMAGE = resource(2);
const intended = createImageToVideoIntendedVideo(TASK_ID);
const VIDEO_PROBE = {
  format: { duration: 4.2, format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
  streams: [{
    codec_name: "h264",
    codec_type: "video" as const,
    height: 720,
    pixel_format: "yuv420p",
    r_frame_rate: "30/1",
    width: 1_280,
  }],
};

function resource(index: number) {
  return resourceRefSchema.parse({
    digest: index.toString(16).padStart(64, "0"),
    id: `res_${index.toString(36).padStart(26, "0")}`,
    schema_version: 1,
    task_id: TASK_ID,
  });
}

function artifact(
  id: string,
  kind: "audio" | "image" | "video",
  digest: string,
  taskId = TASK_ID,
) {
  return artifactRefSchema.parse({
    digest: digest.repeat(64),
    id,
    kind,
    schema_version: 1,
    task_id: taskId,
  });
}

const CANDIDATE = artifact(`art_${"0".repeat(24)}ca`, "video", "3");
const FINAL_VIDEO = {
  artifact: artifact(intended.artifact.id, "video", "3"),
  path: intended.path,
  probe: VIDEO_PROBE,
  size: 8_192,
};

function input(workflow = false) {
  return createImageToVideoInput({
    images: [FIRST_IMAGE, IGNORED_IMAGE],
    parameters: { duration_seconds: 4 },
    prompt: "Slow camera push-in",
    schema_version: 2,
    selection: workflow ? {
      model_id: "workflow-runtime",
      profile_id: "provider_profile_01j00000000000000000000002",
      provider_id: "runninghub",
      workflow_id: "i2v-ltx2",
    } : {
      model_id: "wan2.7-i2v-2026-04-25",
      profile_id: "provider_profile_01j00000000000000000000001",
      provider_id: "dashscope",
    },
  });
}

function resolved(inputValue = input()) {
  return {
    candidate: null,
    final_video: null,
    input: inputValue,
    intended,
    progress: { completed_work: 20, total_work: 100 },
    provider_snapshot: null,
    resolved_capability: {
      selection: inputValue.selection,
      source: inputValue.selection.workflow_id === undefined
        ? "direct" as const
        : "workflow" as const,
    },
    schema_version: 1 as const,
    task_id: TASK_ID,
    warnings: [],
    workspace_path: `workspaces/${TASK_ID}`,
  };
}

function generated(inputValue = input()) {
  return {
    ...resolved(inputValue),
    candidate: CANDIDATE,
    progress: { completed_work: 85, total_work: 100 },
  };
}

function published(inputValue = input()) {
  return {
    ...generated(inputValue),
    final_video: FINAL_VIDEO,
    progress: { completed_work: 95, total_work: 100 },
  };
}

function runtime(): PipelineStepRuntime {
  return {
    emitProgress: vi.fn(async () => undefined),
    externalTaskRef: vi.fn(() => undefined),
    registerExternalTaskRef: vi.fn(async () => undefined),
    taskId: TASK_ID,
  };
}

describe("Image-to-Video generation", () => {
  it.each([
    ["direct", input(false)],
    ["workflow", input(true)],
  ])("sends only the first image with exact %s execution identity", async (_label, inputValue) => {
    const generate = vi.fn(async (
      _request: ImageToVideoGenerationRequest,
      _signal: AbortSignal,
      _runtime: PipelineStepRuntime,
    ) => CANDIDATE);
    const stepRuntime = runtime();

    const result = await generateImageToVideo(
      resolved(inputValue),
      { generation: { generate } },
      new AbortController().signal,
      stepRuntime,
    );

    expect(generate).toHaveBeenCalledWith({
      first_frame: FIRST_IMAGE,
      height: 720,
      parameters: { duration_seconds: 4 },
      prompt: "Slow camera push-in",
      selection: inputValue.selection,
      source: inputValue.selection.workflow_id === undefined ? "direct" : "workflow",
      task_id: TASK_ID,
      width: 1_280,
    }, expect.any(AbortSignal), stepRuntime);
    expect(JSON.stringify(generate.mock.calls)).not.toContain(IGNORED_IMAGE.id);
    expect(result.candidate).toEqual(CANDIDATE);
    expect(result.progress.completed_work).toBe(85);
  });

  it("passes the explicit 1080p canvas to native generation", async () => {
    const inputValue = {
      ...input(),
      width: 1_920 as const,
      height: 1_080 as const,
      parameters: { duration: 12, audio: true, resolution: "1080P" },
    };
    const generate = vi.fn(async () => CANDIDATE);
    await generateImageToVideo(resolved(inputValue), { generation: { generate } }, new AbortController().signal, runtime());
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({
      first_frame: FIRST_IMAGE,
      height: 1_080,
      width: 1_920,
      source: "direct",
      parameters: inputValue.parameters,
    }), expect.any(AbortSignal), expect.any(Object));
  });

  it.each([
    ["kind", artifact(`art_${"0".repeat(24)}ca`, "image", "4")],
    ["task", artifact(`art_${"0".repeat(24)}ca`, "video", "4", "task_foreign")],
    ["final identity", artifact(intended.artifact.id, "video", "4")],
  ])("rejects a candidate with invalid %s", async (_label, candidate) => {
    await expect(generateImageToVideo(
      resolved(),
      { generation: { generate: async () => candidate } },
      new AbortController().signal,
      runtime(),
    )).rejects.toEqual(imageToVideoGenerationStateFailure);
  });

  it("does not repeat generation from a generated checkpoint", async () => {
    const generate = vi.fn(async () => CANDIDATE);
    await expect(generateImageToVideo(
      generated(),
      { generation: { generate } },
      new AbortController().signal,
      runtime(),
    )).rejects.toEqual(imageToVideoPlanningStateFailure);
    expect(generate).not.toHaveBeenCalled();
  });

  it("preserves safe provider failures without automatically repeating generation", async () => {
    const failure = {
      code: "PROVIDER_RATE_LIMITED" as const,
      message: "Video provider quota is exhausted",
      retryable: true,
    };
    await expect(generateImageToVideo(
      resolved(),
      { generation: { generate: async () => { throw failure; } } },
      new AbortController().signal,
      runtime(),
    )).rejects.toEqual(failure);
    const stage = createImageToVideoDefinition().steps.find(({ id }) => id === "generate_video");
    expect(stage?.retryPolicy.decide(failure, 1)).toEqual({ retry: false });
  });

  it("preserves provider cancellation", async () => {
    const controller = new AbortController();
    await expect(generateImageToVideo(
      resolved(),
      {
        generation: {
          generate: async () => {
            controller.abort();
            throw new DOMException("cancelled", "AbortError");
          },
        },
      },
      controller.signal,
      runtime(),
    )).rejects.toMatchObject({ code: "TASK_CANCELLED" });
  });
});

describe("Image-to-Video publication", () => {
  it("publishes the candidate under the exact deterministic final identity", async () => {
    const publishFinal = vi.fn(async (
      _request: ImageToVideoPublicationRequest,
      _signal: AbortSignal,
    ) => FINAL_VIDEO);

    const result = await verifyAndPublishImageToVideo(
      generated(),
      { media: { publishFinal } },
      new AbortController().signal,
      { taskId: TASK_ID },
    );

    expect(publishFinal).toHaveBeenCalledWith({
      candidate: CANDIDATE,
      output: intended,
      task_id: TASK_ID,
    }, expect.any(AbortSignal));
    expect(result.final_video).toEqual(FINAL_VIDEO);
    expect(result.progress.completed_work).toBe(95);
  });

  it.each([
    ["kind", { ...FINAL_VIDEO, artifact: artifact(intended.artifact.id, "image", "3") }],
    ["task", { ...FINAL_VIDEO, artifact: artifact(intended.artifact.id, "video", "3", "task_foreign") }],
    ["identity", { ...FINAL_VIDEO, artifact: artifact(`art_${"0".repeat(24)}xx`, "video", "3") }],
    ["path", { ...FINAL_VIDEO, path: "video/other.mp4" }],
    ["digest", { ...FINAL_VIDEO, artifact: artifact(intended.artifact.id, "video", "4") }],
    ["size", { ...FINAL_VIDEO, size: 0 }],
    ["probe", {
      ...FINAL_VIDEO,
      probe: { ...VIDEO_PROBE, format: { ...VIDEO_PROBE.format, duration: 0 } },
    }],
  ])("rejects final publication with invalid %s", async (_label, publication) => {
    await expect(verifyAndPublishImageToVideo(
      generated(),
      { media: { publishFinal: async () => publication as never } },
      new AbortController().signal,
      { taskId: TASK_ID },
    )).rejects.toEqual(imageToVideoPublicationStateFailure);
  });
});

function finalizationServices(save = async () => undefined) {
  return {
    clock: { now: () => new Date("2026-08-03T10:00:00.000Z") },
    persistence: { saveMetadata: vi.fn(save) },
  };
}

describe("Image-to-Video finalization", () => {
  it("saves completed metadata without re-running generation or publication", async () => {
    const services = finalizationServices();
    const result = await finalizeImageToVideo(
      published(),
      services,
      new AbortController().signal,
      { taskId: TASK_ID },
    );

    expect(services.persistence.saveMetadata).toHaveBeenCalledWith(
      TASK_ID,
      expect.objectContaining({
        completed_at: "2026-08-03T10:00:00.000Z",
        config: expect.objectContaining({
          pipeline_id: "image-to-video",
          pipeline_version: "1.0.0",
        }),
        result: expect.objectContaining({
          final_video: FINAL_VIDEO,
          first_image: FIRST_IMAGE,
          ignored_image_count: 1,
          selected_image_count: 2,
        }),
        status: "completed",
        task_id: TASK_ID,
      }),
      expect.any(AbortSignal),
    );
    expect(result.progress.completed_work).toBe(100);
    expect(result.warnings).toEqual([]);
  });

  it("downgrades only metadata persistence failure to one stable warning", async () => {
    const result = await finalizeImageToVideo(
      published(),
      finalizationServices(async () => { throw new Error("disk unavailable"); }),
      new AbortController().signal,
      { taskId: TASK_ID },
    );
    expect(result.warnings).toEqual([{
      code: "PERSISTENCE_WARNING",
      message: "Image-to-Video metadata could not be saved",
      retryable: false,
    }]);
  });

  it("propagates persistence cancellation and rejects invalid clock output", async () => {
    const controller = new AbortController();
    await expect(finalizeImageToVideo(
      published(),
      finalizationServices(async () => {
        controller.abort();
        throw new DOMException("cancelled", "AbortError");
      }),
      controller.signal,
      { taskId: TASK_ID },
    )).rejects.toMatchObject({ code: "TASK_CANCELLED" });

    await expect(finalizeImageToVideo(
      published(),
      {
        clock: { now: () => new Date(Number.NaN) },
        persistence: { saveMetadata: vi.fn(async () => undefined) },
      },
      new AbortController().signal,
      { taskId: TASK_ID },
    )).rejects.toEqual(imageToVideoFinalizationFailure);
  });
});

it("retains the ordered HappyWan references, MOV publication and secondary last frame through completion", async () => {
  const selection = { ...input().selection, provider_id: "dashscope", model_id: "happywan" };
  const media = [{ kind: "reference_video", url: "https://media.example.test/original.mp4" }];
  const authored = createImageToVideoInput({ schema_version: 2, images: [], media, selection, prompt: "Continue walking",
    parameters: { reference_task_type: "extend", duration: 4, return_last_frame: true, output_format: "mov" } });
  const last_frame = artifact(`art_${"0".repeat(24)}lf`, "image", "7");
  const generate = vi.fn(async () => ({ artifact: CANDIDATE, last_frame }));
  const state = await generateImageToVideo({ ...resolved(authored), intended: { ...intended, path: "video/final.mov" } },
    { generation: { generate } }, new AbortController().signal, runtime());
  expect(generate.mock.calls[0]).toMatchObject([{ media, parameters: authored.parameters }, expect.anything(), expect.anything()]);
  const definition = createImageToVideoDefinition();
  const output = await definition.buildResult({ ...state, progress: {completed_work:100,total_work:100},
    final_video: { ...FINAL_VIDEO, path: "video/final.mov" } });
  expect(output).toMatchObject({ first_image: null, ignored_image_count: 0, selected_image_count: 0, last_frame, final_video: { path: "video/final.mov" } });
});

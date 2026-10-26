import {
  createDigitalHumanInput,
  type PipelineStepRuntime,
} from "@onepix/application";
import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";
import {
  createDigitalHumanIntendedArtifacts,
  digitalHumanFinalizationFailure,
  digitalHumanVideoStateFailure,
  finalizeDigitalHuman,
  generateDigitalHumanTalkingVideo,
  type GenerateTalkingVideoRequest,
} from "@onepix/pipelines";
import { describe, expect, it, vi } from "vitest";

const TASK_ID = "task_digital_human_video";
const intended = createDigitalHumanIntendedArtifacts(TASK_ID);
const CHARACTER = resource(1);
const TEXT_SELECTION = {
  model_id: "text-model",
  profile_id: "provider_profile_01j00000000000000000000001",
  provider_id: "fixture",
} as const;
const SPEECH_SELECTION = {
  model_id: "speech-model",
  profile_id: "provider_profile_01j00000000000000000000002",
  provider_id: "fixture",
} as const;
const VIDEO_SELECTION = {
  model_id: "wan2.7-r2v-2026-06-12",
  profile_id: "provider_profile_01j00000000000000000000003",
  provider_id: "dashscope",
} as const;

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

const AUDIO_PROBE = {
  format: { duration: 3, format_name: "mp3" },
  streams: [{
    channels: 1,
    codec_name: "mp3",
    codec_type: "audio" as const,
    sample_rate: 48_000,
  }],
};
const VIDEO_PROBE = {
  format: { duration: 3, format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
  streams: [
    {
      channels: 1,
      codec_name: "aac",
      codec_type: "audio" as const,
      sample_rate: 48_000,
    },
    {
      codec_name: "h264",
      codec_type: "video" as const,
      height: 1_920,
      pixel_format: "yuv420p",
      r_frame_rate: "30/1",
      width: 1_080,
    },
  ],
};
const PRESENTER = {
  artifact: artifact(intended.presenter.artifact.id, "image", "2"),
  path: intended.presenter.path,
  size: 1_024,
};
const NARRATION = {
  artifact: artifact(intended.narration.artifact.id, "audio", "3"),
  path: intended.narration.path,
  probe: AUDIO_PROBE,
  size: 2_048,
};
const VIDEO = {
  artifact: artifact(intended.video.artifact.id, "video", "4"),
  path: intended.video.path,
  probe: VIDEO_PROBE,
  size: 8_192,
};

function input(workflow = false) {
  return createDigitalHumanInput({
    character: CHARACTER,
    mode: "custom",
    schema_version: 2,
    script: "Custom narration.",
    speech: { mode: "direct", selection: SPEECH_SELECTION },
    text_selection: TEXT_SELECTION,
    user_direction: "Keep eye contact.",
    video: workflow ? {
      parameters: { duration: 3, resolution: "1080P" },
      selection: {
        model_id: "workflow-runtime",
        profile_id: "provider_profile_01j00000000000000000000004",
        provider_id: "runninghub",
        workflow_id: "digital-combination",
      },
    } : { selection: VIDEO_SELECTION },
  });
}

function narrated(inputValue = input()) {
  return {
    final_probe: null,
    input: inputValue,
    intended,
    narration: NARRATION,
    presenter: PRESENTER,
    progress: { completed_work: 70, total_work: 100 },
    provider_snapshot: null,
    resolved_script: inputValue.script,
    schema_version: 1 as const,
    task_id: TASK_ID,
    video: null,
    warnings: [],
    workspace_path: `workspaces/${TASK_ID}`,
  };
}

function videoContext(inputValue = input()) {
  return {
    ...narrated(inputValue),
    progress: { completed_work: 95, total_work: 100 },
    video: VIDEO,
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

function videoServices(publication: unknown = VIDEO) {
  return {
    capabilities: { validateVideo: vi.fn(async () => {}) },
    assets: {
      generateTalkingVideo: vi.fn(async (
        _request: GenerateTalkingVideoRequest,
        _signal: AbortSignal,
        _runtime: PipelineStepRuntime,
      ) => publication as never),
    },
  };
}

describe("Digital Human talking video", () => {
  it.each([
    ["direct", input()],
    ["workflow", input(true)],
  ])("passes exact semantic media roles and %s provider settings", async (_label, inputValue) => {
    const services = videoServices();
    const stepRuntime = runtime();
    const result = await generateDigitalHumanTalkingVideo(
      narrated(inputValue), services, new AbortController().signal, stepRuntime,
    );

    expect(services.assets.generateTalkingVideo).toHaveBeenCalledWith({
      narration: NARRATION.artifact,
      output: intended.video,
      parameters: inputValue.video.parameters,
      presenter: PRESENTER.artifact,
      selection: inputValue.video.selection,
      task_id: TASK_ID,
      user_direction: "Keep eye contact.",
    }, expect.any(AbortSignal), stepRuntime);
    expect(result.video).toEqual(VIDEO);
    expect(result.progress.completed_work).toBe(95);
    expect(Object.isFrozen(result.video)).toBe(true);
  });

  it.each([
    ["probe", { artifact: VIDEO.artifact, path: VIDEO.path, size: 1 }],
    ["kind", { ...VIDEO, artifact: artifact(intended.video.artifact.id, "image", "5") }],
    ["task", { ...VIDEO, artifact: artifact(intended.video.artifact.id, "video", "5", "task_foreign") }],
    ["path", { ...VIDEO, path: "video/other.mp4" }],
  ])("rejects generated video with invalid %s", async (_label, publication) => {
    await expect(generateDigitalHumanTalkingVideo(
      narrated(),
      videoServices(publication),
      new AbortController().signal,
      runtime(),
    )).rejects.toEqual(digitalHumanVideoStateFailure);
  });

  it("preserves provider cancellation across submit or collect boundaries", async () => {
    const controller = new AbortController();
    const services = videoServices();
    services.assets.generateTalkingVideo.mockImplementation(async (
      _request: GenerateTalkingVideoRequest,
      _signal: AbortSignal,
      stepRuntime: PipelineStepRuntime,
    ) => {
      await stepRuntime.registerExternalTaskRef("digital-human.video", "external-1");
      controller.abort();
      throw new DOMException("cancelled", "AbortError");
    });
    await expect(generateDigitalHumanTalkingVideo(
      narrated(input(true)), services, controller.signal, runtime(),
    )).rejects.toMatchObject({ code: "TASK_CANCELLED" });
  });
});

function finalizationServices(options: {
  probe?: unknown;
  save?: () => Promise<void>;
} = {}) {
  return {
    clock: { now: () => new Date("2026-08-03T10:00:00.000Z") },
    media: {
      probe: vi.fn(async () => (options.probe ?? VIDEO_PROBE) as never),
    },
    persistence: {
      saveMetadata: vi.fn(options.save ?? (async () => undefined)),
    },
  };
}

describe("Digital Human finalization", () => {
  it("re-probes the exact final artifact and saves completed metadata", async () => {
    const services = finalizationServices();
    const result = await finalizeDigitalHuman(
      videoContext(), services, new AbortController().signal,
      { taskId: TASK_ID },
    );

    expect(services.media.probe).toHaveBeenCalledWith(
      VIDEO.artifact,
      expect.any(AbortSignal),
    );
    expect(services.persistence.saveMetadata).toHaveBeenCalledWith(
      TASK_ID,
      expect.objectContaining({
        completed_at: "2026-08-03T10:00:00.000Z",
        status: "completed",
        task_id: TASK_ID,
      }),
      expect.any(AbortSignal),
    );
    expect(result.final_probe).toEqual(VIDEO_PROBE);
    expect(result.progress.completed_work).toBe(100);
    expect(result.warnings).toEqual([]);
  });

  it("downgrades only metadata persistence failure to one stable warning", async () => {
    const services = finalizationServices({
      save: async () => { throw new Error("disk unavailable"); },
    });
    const result = await finalizeDigitalHuman(
      videoContext(), services, new AbortController().signal,
      { taskId: TASK_ID },
    );
    expect(result.warnings).toEqual([{
      code: "PERSISTENCE_WARNING",
      message: "Digital Human metadata could not be saved",
      retryable: false,
    }]);
  });

  it.each([
    ["zero duration", { ...VIDEO_PROBE, format: { ...VIDEO_PROBE.format, duration: 0 } }],
    ["malformed probe", { format: { duration: 3 }, streams: [] }],
  ])("rejects %s without writing metadata", async (_label, probe) => {
    const services = finalizationServices({ probe });
    await expect(finalizeDigitalHuman(
      videoContext(), services, new AbortController().signal,
      { taskId: TASK_ID },
    )).rejects.toEqual(digitalHumanFinalizationFailure);
    expect(services.persistence.saveMetadata).not.toHaveBeenCalled();
  });

  it("propagates persistence cancellation instead of reporting a warning", async () => {
    const controller = new AbortController();
    const services = finalizationServices({
      save: async () => {
        controller.abort();
        throw new DOMException("cancelled", "AbortError");
      },
    });
    await expect(finalizeDigitalHuman(
      videoContext(), services, controller.signal, { taskId: TASK_ID },
    )).rejects.toMatchObject({ code: "TASK_CANCELLED" });
  });
});

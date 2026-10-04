import {
  createActionTransferInput,
  type PipelineStepRuntime,
} from "@onepix/application";
import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";
import {
  actionTransferFinalizationFailure,
  actionTransferGenerationStateFailure,
  actionTransferProgress,
  actionTransferPublicationStateFailure,
  createActionTransferIntendedVideo,
  finalizeActionTransfer,
  generateActionTransferVideo,
  verifyAndPublishActionTransfer,
  type ActionTransferGenerationRequest,
  type ActionTransferPublicationRequest,
} from "@onepix/pipelines";
import { describe, expect, it, vi } from "vitest";

const TASK_ID = "task_action_transfer_generation";
const CHARACTER_IMAGE = resource(1);
const REFERENCE_VIDEO = resource(2);
const intended = createActionTransferIntendedVideo(TASK_ID);
const VIDEO_PROBE = {
  format: { duration: 10, format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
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
  return createActionTransferInput({
    character_image: CHARACTER_IMAGE,
    parameters: { resolution: "1080P" },
    prompt: "Match the reference dance",
    reference_video: REFERENCE_VIDEO,
    schema_version: 2,
    selection: workflow ? {
      model_id: "workflow-runtime",
      profile_id: "provider_profile_01j00000000000000000000002",
      provider_id: "runninghub",
      workflow_id: "af-motion-transfer",
    } : {
      model_id: "wan2.7-videoedit",
      profile_id: "provider_profile_01j00000000000000000000001",
      provider_id: "dashscope",
    },
  });
}

function resolved(inputValue = input()) {
  const workflow = inputValue.selection.workflow_id !== undefined;
  return {
    candidate: null,
    final_video: null,
    input: inputValue,
    intended,
    progress: actionTransferProgress(20),
    provider_snapshot: null,
    reference_window_seconds: 30,
    resolved_capability: {
      provider_duration_seconds: workflow ? 30 : 10,
      selection: inputValue.selection,
      source: workflow ? "workflow" as const : "direct" as const,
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
    progress: actionTransferProgress(85),
  };
}

function published(inputValue = input()) {
  return {
    ...generated(inputValue),
    final_video: FINAL_VIDEO,
    progress: actionTransferProgress(95),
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

describe("Action Transfer generation", () => {
  it.each([
    ["direct", input(false)],
    ["workflow", input(true)],
  ])("sends the exact dual-resource %s generation request", async (_label, inputValue) => {
    const generate = vi.fn(async (
      _request: ActionTransferGenerationRequest,
      _signal: AbortSignal,
      _runtime: PipelineStepRuntime,
    ) => CANDIDATE);
    const stepRuntime = runtime();

    const result = await generateActionTransferVideo(
      resolved(inputValue),
      { generation: { generate } },
      new AbortController().signal,
      stepRuntime,
    );

    expect(generate).toHaveBeenCalledWith({
      character_image: CHARACTER_IMAGE,
      height: 720,
      parameters: { resolution: "1080P" },
      prompt: "Match the reference dance",
      provider_duration_seconds:
        inputValue.selection.workflow_id === undefined ? 10 : 30,
      reference_video: REFERENCE_VIDEO,
      selection: inputValue.selection,
      source: inputValue.selection.workflow_id === undefined ? "direct" : "workflow",
      task_id: TASK_ID,
      width: 1_280,
    }, expect.any(AbortSignal), stepRuntime);
    expect(result.candidate).toEqual(CANDIDATE);
    expect(result.progress).toEqual(actionTransferProgress(85));
  });

  it.each([
    ["kind", artifact(`art_${"0".repeat(24)}ca`, "image", "4")],
    ["task", artifact(`art_${"0".repeat(24)}ca`, "video", "4", "task_foreign")],
    ["final identity", artifact(intended.artifact.id, "video", "4")],
  ])("rejects a candidate with invalid %s", async (_label, candidate) => {
    await expect(generateActionTransferVideo(
      resolved(),
      { generation: { generate: async () => candidate } },
      new AbortController().signal,
      runtime(),
    )).rejects.toEqual(actionTransferGenerationStateFailure);
  });

  it("preserves provider cancellation", async () => {
    const controller = new AbortController();
    await expect(generateActionTransferVideo(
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

describe("Action Transfer publication", () => {
  it("publishes the candidate under the exact deterministic final identity", async () => {
    const publishFinal = vi.fn(async (
      _request: ActionTransferPublicationRequest,
      _signal: AbortSignal,
    ) => FINAL_VIDEO);

    const result = await verifyAndPublishActionTransfer(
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
    expect(result.progress).toEqual(actionTransferProgress(95));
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
    await expect(verifyAndPublishActionTransfer(
      generated(),
      { media: { publishFinal: async () => publication as never } },
      new AbortController().signal,
      { taskId: TASK_ID },
    )).rejects.toEqual(actionTransferPublicationStateFailure);
  });
});

function finalizationServices(save = async () => undefined) {
  return {
    clock: { now: () => new Date("2026-08-03T10:00:00.000Z") },
    persistence: { saveMetadata: vi.fn(save) },
  };
}

describe("Action Transfer finalization", () => {
  it("saves strict completed metadata with both durations", async () => {
    const services = finalizationServices();
    const result = await finalizeActionTransfer(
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
          pipeline_id: "action-transfer",
          pipeline_version: "1.0.0",
        }),
        result: expect.objectContaining({
          character_image: CHARACTER_IMAGE,
          final_video: FINAL_VIDEO,
          provider_duration_seconds: 10,
          reference_video: REFERENCE_VIDEO,
          reference_window_seconds: 30,
          source: "direct",
        }),
        status: "completed",
        task_id: TASK_ID,
      }),
      expect.any(AbortSignal),
    );
    expect(result.progress).toEqual(actionTransferProgress(100));
    expect(result.warnings).toEqual([]);
  });

  it("downgrades only metadata persistence failure to one stable warning", async () => {
    const result = await finalizeActionTransfer(
      published(),
      finalizationServices(async () => { throw new Error("disk unavailable"); }),
      new AbortController().signal,
      { taskId: TASK_ID },
    );
    expect(result.warnings).toEqual([{
      code: "PERSISTENCE_WARNING",
      message: "Action Transfer metadata could not be saved",
      retryable: false,
    }]);
  });

  it("propagates cancellation and rejects an invalid clock", async () => {
    const controller = new AbortController();
    await expect(finalizeActionTransfer(
      published(),
      finalizationServices(async () => {
        controller.abort();
        throw new DOMException("cancelled", "AbortError");
      }),
      controller.signal,
      { taskId: TASK_ID },
    )).rejects.toMatchObject({ code: "TASK_CANCELLED" });

    await expect(finalizeActionTransfer(
      published(),
      {
        clock: { now: () => new Date(Number.NaN) },
        persistence: { saveMetadata: vi.fn(async () => undefined) },
      },
      new AbortController().signal,
      { taskId: TASK_ID },
    )).rejects.toEqual(actionTransferFinalizationFailure);
  });
});

import { createImageToVideoInput } from "@onepix/application";
import { resourceRefSchema, type ResourceRef } from "@onepix/domain";
import {
  createImageToVideoIntendedVideo,
  imageToVideoPlanningStateFailure,
  resolveImageToVideoCapability,
  setupImageToVideoEnvironment,
  type ImageToVideoImageCheckRequest,
  type ImageToVideoResolvedCapability,
} from "@onepix/pipelines";
import { describe, expect, it, vi } from "vitest";

const TASK_ID = "task_image_to_video_planning";

function resource(index: number, taskId = TASK_ID): ResourceRef {
  return resourceRefSchema.parse({
    digest: index.toString(16).padStart(64, "0"),
    id: `res_${index.toString(36).padStart(26, "0")}`,
    schema_version: 1,
    task_id: taskId,
  });
}

const FIRST_IMAGE = resource(1);
const IGNORED_IMAGE = resource(2);

function input(selection: {
  readonly model_id: string;
  readonly profile_id: string;
  readonly provider_id: string;
  readonly workflow_id?: string;
} = {
  model_id: "wan2.7-i2v-2026-04-25",
  profile_id: "provider_profile_01j00000000000000000000001",
  provider_id: "dashscope",
}) {
  return createImageToVideoInput({
    images: [FIRST_IMAGE, IGNORED_IMAGE],
    parameters: {},
    prompt: "Slow camera push-in",
    schema_version: 2,
    selection,
  });
}

function initial(inputValue = input()) {
  return {
    candidate: null,
    final_video: null,
    input: inputValue,
    intended: null,
    progress: { completed_work: 0, total_work: 100 },
    provider_snapshot: null,
    resolved_capability: null,
    schema_version: 1 as const,
    task_id: TASK_ID,
    warnings: [],
    workspace_path: `workspaces/${TASK_ID}`,
  };
}

function setup(inputValue = input()) {
  return {
    ...initial(inputValue),
    intended: createImageToVideoIntendedVideo(TASK_ID),
    progress: { completed_work: 10, total_work: 100 },
  };
}

describe("Image-to-Video environment setup", () => {
  it("prepares one workspace and checks every image in exact input order", async () => {
    const effects: string[] = [];
    const prepare = vi.fn(async () => {
      effects.push("prepare");
    });
    const assertImage = vi.fn(async ({ resource: image }: ImageToVideoImageCheckRequest) => {
      effects.push(image.id);
    });

    const result = await setupImageToVideoEnvironment(
      initial(),
      { media: { assertImage }, workspace: { prepare } },
      new AbortController().signal,
      { taskId: TASK_ID },
    );

    expect(prepare).toHaveBeenCalledWith(TASK_ID, expect.any(AbortSignal));
    expect(assertImage.mock.calls.map(([request]) => request.resource)).toEqual([
      FIRST_IMAGE,
      IGNORED_IMAGE,
    ]);
    expect(assertImage.mock.calls.map(([request]) => request.task_id)).toEqual([
      TASK_ID,
      TASK_ID,
    ]);
    expect(effects).toEqual(["prepare", FIRST_IMAGE.id, IGNORED_IMAGE.id]);
    expect(result).toEqual(setup());
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.intended)).toBe(true);
  });

  it("rejects cross-task input before effects and maps wrong media kind", async () => {
    const prepare = vi.fn(async () => undefined);
    const assertImage = vi.fn(async () => undefined);
    const foreignInput = {
      ...input(),
      images: [FIRST_IMAGE, resource(9, "task_foreign")],
    };

    await expect(setupImageToVideoEnvironment(
      { ...initial(), input: foreignInput },
      { media: { assertImage }, workspace: { prepare } },
      new AbortController().signal,
      { taskId: TASK_ID },
    )).rejects.toEqual(imageToVideoPlanningStateFailure);
    expect(prepare).not.toHaveBeenCalled();
    expect(assertImage).not.toHaveBeenCalled();

    assertImage.mockRejectedValueOnce(new Error("not an image"));
    await expect(setupImageToVideoEnvironment(
      initial(),
      { media: { assertImage }, workspace: { prepare } },
      new AbortController().signal,
      { taskId: TASK_ID },
    )).rejects.toEqual(imageToVideoPlanningStateFailure);
  });

  it("stops ordered validation when cancellation occurs on an ignored image", async () => {
    const controller = new AbortController();
    const assertImage = vi.fn(async ({ resource: image }: ImageToVideoImageCheckRequest) => {
      if (image.id === IGNORED_IMAGE.id) {
        controller.abort();
        throw new DOMException("cancelled", "AbortError");
      }
    });

    await expect(setupImageToVideoEnvironment(
      initial(),
      { media: { assertImage }, workspace: { prepare: async () => undefined } },
      controller.signal,
      { taskId: TASK_ID },
    )).rejects.toMatchObject({ code: "TASK_CANCELLED" });
    expect(assertImage).toHaveBeenCalledTimes(2);
  });
});

describe("Image-to-Video capability resolution", () => {
  it.each([
    [
      "direct",
      {
        model_id: "wan2.7-i2v-2026-04-25",
        profile_id: "provider_profile_01j00000000000000000000001",
        provider_id: "dashscope",
      },
      "direct",
    ],
    [
      "workflow",
      {
        model_id: "workflow-runtime",
        profile_id: "provider_profile_01j00000000000000000000002",
        provider_id: "runninghub",
        workflow_id: "i2v-ltx2",
      },
      "workflow",
    ],
  ] as const)("pins one exact %s capability", async (_label, selection, source) => {
    const inputValue = input(selection);
    const resolved: ImageToVideoResolvedCapability = { selection, source };
    const resolve = vi.fn(async () => resolved);

    const result = await resolveImageToVideoCapability(
      setup(inputValue),
      { capabilities: { resolve } },
      new AbortController().signal,
      { taskId: TASK_ID },
    );

    expect(resolve).toHaveBeenCalledWith({
      selection,
      task_id: TASK_ID,
    }, expect.any(AbortSignal));
    expect(result.resolved_capability).toEqual(resolved);
    expect(result.progress).toEqual({ completed_work: 20, total_work: 100 });
    expect(Object.isFrozen(result.resolved_capability)).toBe(true);
  });

  it.each([
    ["forged model", {
      selection: {
        model_id: "forged",
        profile_id: "provider_profile_01j00000000000000000000001",
        provider_id: "dashscope",
      },
      source: "direct",
    }],
    ["workflow-bearing direct", {
      selection: {
        model_id: "wan2.7-i2v-2026-04-25",
        profile_id: "provider_profile_01j00000000000000000000001",
        provider_id: "dashscope",
        workflow_id: "i2v-forged",
      },
      source: "direct",
    }],
    ["workflow source without workflow identity", {
      selection: {
        model_id: "wan2.7-i2v-2026-04-25",
        profile_id: "provider_profile_01j00000000000000000000001",
        provider_id: "dashscope",
      },
      source: "workflow",
    }],
  ] as const)("rejects %s resolver output", async (_label, resolved) => {
    await expect(resolveImageToVideoCapability(
      setup(),
      { capabilities: { resolve: async () => resolved as ImageToVideoResolvedCapability } },
      new AbortController().signal,
      { taskId: TASK_ID },
    )).rejects.toEqual(imageToVideoPlanningStateFailure);
  });

  it("preserves provider cancellation and never reaches generation", async () => {
    const controller = new AbortController();
    const generate = vi.fn();
    const capabilities = {
      resolve: async () => {
        controller.abort();
        throw new DOMException("cancelled", "AbortError");
      },
    };

    await expect(resolveImageToVideoCapability(
      setup(),
      { capabilities },
      controller.signal,
      { taskId: TASK_ID },
    )).rejects.toMatchObject({ code: "TASK_CANCELLED" });
    expect(generate).not.toHaveBeenCalled();
  });
});

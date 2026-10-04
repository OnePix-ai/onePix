import { createActionTransferInput } from "@onepix/application";
import { resourceRefSchema } from "@onepix/domain";
import {
  actionTransferPlanningStateFailure,
  actionTransferProgress,
  createActionTransferIntendedVideo,
  parseActionTransferInitialContext,
  parseActionTransferResolvedContext,
  parseActionTransferSetupContext,
  resolveActionTransferCapability,
  setupActionTransferEnvironment,
  type ActionTransferMediaInspectionRequest,
  type ActionTransferResolvedCapability,
} from "@onepix/pipelines";
import { describe, expect, it, vi } from "vitest";

const TASK_ID = "task_action_transfer_planning";
const CHARACTER_IMAGE = resourceRefSchema.parse({
  digest: "5".repeat(64),
  id: `res_${"0".repeat(25)}5`,
  schema_version: 1,
  task_id: TASK_ID,
});
const REFERENCE_VIDEO = resourceRefSchema.parse({
  digest: "6".repeat(64),
  id: `res_${"0".repeat(25)}6`,
  schema_version: 1,
  task_id: TASK_ID,
});
const SELECTION = {
  model_id: "wan2.7-videoedit",
  profile_id: "provider_profile_01j00000000000000000000001",
  provider_id: "dashscope",
};
function input(selection: {
  readonly model_id: string;
  readonly profile_id: string;
  readonly provider_id: string;
  readonly workflow_id?: string;
} = SELECTION) {
  return createActionTransferInput({
    character_image: CHARACTER_IMAGE,
    prompt: "Match the reference dance",
    reference_video: REFERENCE_VIDEO,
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
    progress: actionTransferProgress(0),
    provider_snapshot: null,
    reference_window_seconds: null,
    resolved_capability: null,
    schema_version: 1 as const,
    task_id: TASK_ID,
    warnings: [],
    workspace_path: `workspaces/${TASK_ID}`,
  };
}

function setupContext(inputValue = input(), referenceWindowSeconds = 30) {
  return {
    ...initial(inputValue),
    intended: createActionTransferIntendedVideo(TASK_ID),
    progress: actionTransferProgress(10),
    reference_window_seconds: referenceWindowSeconds,
  };
}

describe("Action Transfer planning state", () => {
  it("pins parser checkpoints to the runtime task", () => {
    const setup = {
      ...initial(),
      intended: createActionTransferIntendedVideo(TASK_ID),
      progress: actionTransferProgress(10),
      reference_window_seconds: 30,
    };
    const resolved = {
      ...setup,
      progress: actionTransferProgress(20),
      resolved_capability: {
        provider_duration_seconds: 10,
        selection: SELECTION,
        source: "direct" as const,
      },
    };

    expect(parseActionTransferInitialContext(initial(), { taskId: TASK_ID }))
      .toEqual(initial());
    expect(parseActionTransferSetupContext(setup, { taskId: TASK_ID })).toEqual(setup);
    expect(parseActionTransferResolvedContext(resolved, { taskId: TASK_ID }))
      .toEqual(resolved);
    expect(() => parseActionTransferSetupContext(setup, { taskId: "task_other" }))
      .toThrow();
  });

  it("returns one immutable sanitized failure for malformed planning state", () => {
    expect(() => parseActionTransferInitialContext({
      ...initial(),
      progress: actionTransferProgress(10),
    }, { taskId: TASK_ID })).toThrow(actionTransferPlanningStateFailure);
    expect(actionTransferPlanningStateFailure).toEqual({
      code: "WORKFLOW_FAILED",
      message: "Action Transfer planning state is invalid",
      retryable: false,
    });
    expect(Object.isFrozen(actionTransferPlanningStateFailure)).toBe(true);
  });
});

describe("Action Transfer environment setup", () => {
  it("prepares one workspace and inspects both exact task-owned resources", async () => {
    const effects: string[] = [];
    const prepare = vi.fn(async () => {
      effects.push("prepare");
    });
    const inspectInputs = vi.fn(
      async (request: ActionTransferMediaInspectionRequest) => {
        effects.push(request.character_image.id, request.reference_video.id);
        return { reference_window_seconds: 30 };
      },
    );

    const result = await setupActionTransferEnvironment(
      initial(),
      { media: { inspectInputs }, workspace: { prepare } },
      new AbortController().signal,
      { taskId: TASK_ID },
    );

    expect(prepare).toHaveBeenCalledWith(TASK_ID, expect.any(AbortSignal));
    expect(inspectInputs).toHaveBeenCalledWith({
      character_image: CHARACTER_IMAGE,
      reference_video: REFERENCE_VIDEO,
      task_id: TASK_ID,
    }, expect.any(AbortSignal));
    expect(effects).toEqual(["prepare", CHARACTER_IMAGE.id, REFERENCE_VIDEO.id]);
    expect(result).toEqual(setupContext());
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.intended)).toBe(true);
  });

  it.each([1, 30])("accepts a normalized %d-second reference window", async (window) => {
    const result = await setupActionTransferEnvironment(
      initial(),
      {
        media: { inspectInputs: async () => ({ reference_window_seconds: window }) },
        workspace: { prepare: async () => undefined },
      },
      new AbortController().signal,
      { taskId: TASK_ID },
    );
    expect(result.reference_window_seconds).toBe(window);
  });

  it.each([0, 1.5, 31, Number.NaN])(
    "rejects a malformed %s-second inspection response",
    async (window) => {
      await expect(setupActionTransferEnvironment(
        initial(),
        {
          media: { inspectInputs: async () => ({ reference_window_seconds: window }) },
          workspace: { prepare: async () => undefined },
        },
        new AbortController().signal,
        { taskId: TASK_ID },
      )).rejects.toEqual(actionTransferPlanningStateFailure);
    },
  );

  it("preserves cancellation without advancing state", async () => {
    const controller = new AbortController();
    const inspectInputs = vi.fn(async () => {
      controller.abort();
      throw new DOMException("cancelled", "AbortError");
    });

    await expect(setupActionTransferEnvironment(
      initial(),
      {
        media: { inspectInputs },
        workspace: { prepare: async () => undefined },
      },
      controller.signal,
      { taskId: TASK_ID },
    )).rejects.toMatchObject({ code: "TASK_CANCELLED" });
    expect(inspectInputs).toHaveBeenCalledTimes(1);
  });
});

describe("Action Transfer capability resolution", () => {
  it.each([
    [
      "direct",
      SELECTION,
      { provider_duration_seconds: 10, selection: SELECTION, source: "direct" },
    ],
    [
      "workflow",
      {
        model_id: "workflow-runtime",
        profile_id: "provider_profile_01j00000000000000000000002",
        provider_id: "runninghub",
        workflow_id: "af-motion-transfer",
      },
      {
        provider_duration_seconds: 30,
        selection: {
          model_id: "workflow-runtime",
          profile_id: "provider_profile_01j00000000000000000000002",
          provider_id: "runninghub",
          workflow_id: "af-motion-transfer",
        },
        source: "workflow",
      },
    ],
  ] as const)("pins one exact %s capability", async (_label, selection, resolved) => {
    const inputValue = input(selection);
    const resolve = vi.fn(async () => resolved as ActionTransferResolvedCapability);

    const result = await resolveActionTransferCapability(
      setupContext(inputValue),
      { capabilities: { resolve } },
      new AbortController().signal,
      { taskId: TASK_ID },
    );

    expect(resolve).toHaveBeenCalledWith({
      reference_window_seconds: 30,
      selection,
      task_id: TASK_ID,
    }, expect.any(AbortSignal));
    expect(result.resolved_capability).toEqual(resolved);
    expect(result.progress).toEqual(actionTransferProgress(20));
    expect(Object.isFrozen(result.resolved_capability)).toBe(true);
  });

  it.each([
    ["selection drift", {
      provider_duration_seconds: 10,
      selection: { ...SELECTION, model_id: "forged" },
      source: "direct",
    }],
    ["workflow-bearing direct", {
      provider_duration_seconds: 10,
      selection: { ...SELECTION, workflow_id: "af-forged" },
      source: "direct",
    }],
    ["workflow source without identity", {
      provider_duration_seconds: 10,
      selection: SELECTION,
      source: "workflow",
    }],
    ["zero provider duration", {
      provider_duration_seconds: 0,
      selection: SELECTION,
      source: "direct",
    }],
    ["fractional provider duration", {
      provider_duration_seconds: 9.5,
      selection: SELECTION,
      source: "direct",
    }],
  ] as const)("rejects %s resolver output", async (_label, resolved) => {
    await expect(resolveActionTransferCapability(
      setupContext(),
      {
        capabilities: {
          resolve: async () => resolved as unknown as ActionTransferResolvedCapability,
        },
      },
      new AbortController().signal,
      { taskId: TASK_ID },
    )).rejects.toEqual(actionTransferPlanningStateFailure);
  });

  it("preserves provider cancellation", async () => {
    const controller = new AbortController();
    await expect(resolveActionTransferCapability(
      setupContext(),
      {
        capabilities: {
          resolve: async () => {
            controller.abort();
            throw new DOMException("cancelled", "AbortError");
          },
        },
      },
      controller.signal,
      { taskId: TASK_ID },
    )).rejects.toMatchObject({ code: "TASK_CANCELLED" });
  });
});

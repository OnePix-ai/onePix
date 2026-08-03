import { createActionTransferInput } from "@onepix/application";
import { resourceRefSchema } from "@onepix/domain";
import {
  actionTransferPlanningStateFailure,
  actionTransferProgress,
  createActionTransferIntendedVideo,
  parseActionTransferInitialContext,
  parseActionTransferResolvedContext,
  parseActionTransferSetupContext,
} from "@onepix/pipelines";
import { describe, expect, it } from "vitest";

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
const SELECTION = { model_id: "wan2.7-videoedit", provider_id: "dashscope" };
const INPUT = createActionTransferInput({
  character_image: CHARACTER_IMAGE,
  prompt: "Match the reference dance",
  reference_video: REFERENCE_VIDEO,
  schema_version: 1,
  selection: SELECTION,
});

function initial() {
  return {
    candidate: null,
    final_video: null,
    input: INPUT,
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

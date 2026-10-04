import { createActionTransferInput } from "@onepix/application";
import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";
import {
  actionTransferProgress,
  createActionTransferDefinition,
  createActionTransferIntendedVideo,
  validatePipelineDefinition,
} from "@onepix/pipelines";
import { describe, expect, it } from "vitest";

const TASK_ID = "task_action_transfer_definition";
const CHARACTER_IMAGE = resourceRefSchema.parse({
  digest: "1".repeat(64),
  id: `res_${"0".repeat(25)}1`,
  schema_version: 1,
  task_id: TASK_ID,
});
const REFERENCE_VIDEO = resourceRefSchema.parse({
  digest: "2".repeat(64),
  id: `res_${"0".repeat(25)}2`,
  schema_version: 1,
  task_id: TASK_ID,
});
const INPUT = createActionTransferInput({
  character_image: CHARACTER_IMAGE,
  prompt: "Match the reference dance",
  reference_video: REFERENCE_VIDEO,
  schema_version: 2,
  selection: {
    model_id: "wan2.7-videoedit",
    profile_id: "provider_profile_01j00000000000000000000001",
    provider_id: "dashscope",
  },
});
const intended = createActionTransferIntendedVideo(TASK_ID);
const CANDIDATE = artifactRefSchema.parse({
  digest: "3".repeat(64),
  id: `art_${"0".repeat(24)}ca`,
  kind: "video",
  schema_version: 1,
  task_id: TASK_ID,
});
const FINAL_VIDEO = {
  artifact: artifactRefSchema.parse({
    digest: CANDIDATE.digest,
    id: intended.artifact.id,
    kind: "video",
    schema_version: 1,
    task_id: TASK_ID,
  }),
  path: intended.path,
  probe: {
    format: { duration: 10, format_name: "mp4" },
    streams: [{
      codec_name: "h264",
      codec_type: "video" as const,
      height: 720,
      pixel_format: "yuv420p",
      r_frame_rate: "30/1",
      width: 1_280,
    }],
  },
  size: 8_192,
};

function finalizedContext() {
  return {
    candidate: CANDIDATE,
    final_video: FINAL_VIDEO,
    input: INPUT,
    intended,
    progress: actionTransferProgress(100),
    provider_snapshot: null,
    reference_window_seconds: 30,
    resolved_capability: {
      provider_duration_seconds: 10,
      selection: INPUT.selection,
      source: "direct" as const,
    },
    schema_version: 1 as const,
    task_id: TASK_ID,
    warnings: [],
    workspace_path: `workspaces/${TASK_ID}`,
  };
}

describe("Action Transfer definition", () => {
  it("declares one strict five-step pipeline in exact order", () => {
    const definition = createActionTransferDefinition();
    expect(definition.id).toBe("action-transfer");
    expect(definition.version).toBe("1.0.0");
    expect(definition.steps.map(({ id }) => id)).toEqual([
      "setup_environment",
      "resolve_capability",
      "generate_video",
      "verify_and_publish",
      "finalize",
    ]);
    expect(definition.steps.every(({ version }) => version === "1.0.0")).toBe(true);
    expect(() => validatePipelineDefinition(definition)).not.toThrow();
  });

  it("creates exact null-initial state and rejects premature output", async () => {
    const definition = createActionTransferDefinition();
    const context = await definition.createContext(INPUT, {
      emitProgress: async () => undefined,
      taskId: TASK_ID,
    });
    expect(context).toEqual({
      candidate: null,
      final_video: null,
      input: INPUT,
      intended: null,
      progress: actionTransferProgress(0),
      provider_snapshot: null,
      reference_window_seconds: null,
      resolved_capability: null,
      schema_version: 1,
      task_id: TASK_ID,
      warnings: [],
      workspace_path: `workspaces/${TASK_ID}`,
    });
    expect(Object.isFrozen(context)).toBe(true);
    expect(Object.isFrozen(context.input.parameters)).toBe(true);
    await expect(definition.buildResult({
      ...context,
      intended,
      progress: actionTransferProgress(10),
      reference_window_seconds: 30,
    })).rejects.toBeDefined();
  });

  it("builds the strict output only from finalized state", async () => {
    await expect(createActionTransferDefinition().buildResult(finalizedContext()))
      .resolves.toEqual({
        character_image: CHARACTER_IMAGE,
        final_video: FINAL_VIDEO,
        pipeline: { id: "action-transfer", version: "1.0.0" },
        prompt: "Match the reference dance",
        provider_duration_seconds: 10,
        reference_video: REFERENCE_VIDEO,
        reference_window_seconds: 30,
        schema_version: 1,
        selection: INPUT.selection,
        source: "direct",
        task_id: TASK_ID,
        warnings: [],
      });
  });

  it("binds every checkpoint to one provider snapshot trace", async () => {
    const trace = {
      provider_snapshot_id: `provider_snapshot_${"a".repeat(64)}` as const,
      provider_snapshot_sha256: "a".repeat(64),
    };
    const definition = createActionTransferDefinition({ provider_snapshot: trace });
    const context = await definition.createContext(INPUT, {
      emitProgress: async () => undefined,
      taskId: TASK_ID,
    });
    expect(context.provider_snapshot).toEqual(trace);
    expect(() => definition.contextSchema.parse({
      ...context,
      provider_snapshot: {
        provider_snapshot_id: `provider_snapshot_${"b".repeat(64)}`,
        provider_snapshot_sha256: "b".repeat(64),
      },
    })).toThrow(/snapshot/i);
  });
});

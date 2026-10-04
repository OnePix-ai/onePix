import { createImageToVideoInput } from "@onepix/application";
import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";
import {
  createImageToVideoDefinition,
  createImageToVideoIntendedVideo,
  validatePipelineDefinition,
} from "@onepix/pipelines";
import { describe, expect, it } from "vitest";

const TASK_ID = "task_image_to_video_definition";
const FIRST_IMAGE = resourceRefSchema.parse({
  digest: "1".repeat(64),
  id: `res_${"0".repeat(25)}1`,
  schema_version: 1,
  task_id: TASK_ID,
});
const IGNORED_IMAGE = resourceRefSchema.parse({
  digest: "2".repeat(64),
  id: `res_${"0".repeat(25)}2`,
  schema_version: 1,
  task_id: TASK_ID,
});
const INPUT = createImageToVideoInput({
  images: [FIRST_IMAGE, IGNORED_IMAGE],
  parameters: {},
  prompt: "Slow camera push-in",
  schema_version: 2,
  selection: {
    model_id: "wan2.7-i2v-2026-04-25",
    profile_id: "provider_profile_01j00000000000000000000001",
    provider_id: "dashscope",
  },
});
const intended = createImageToVideoIntendedVideo(TASK_ID);
const CANDIDATE = artifactRefSchema.parse({
  digest: "3".repeat(64),
  id: `art_${"0".repeat(24)}ca`,
  kind: "video",
  schema_version: 1,
  task_id: TASK_ID,
});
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
const FINAL_VIDEO = {
  artifact: artifactRefSchema.parse({
    digest: CANDIDATE.digest,
    id: intended.artifact.id,
    kind: "video",
    schema_version: 1,
    task_id: TASK_ID,
  }),
  path: intended.path,
  probe: VIDEO_PROBE,
  size: 8_192,
};

function finalizedContext() {
  return {
    candidate: CANDIDATE,
    final_video: FINAL_VIDEO,
    input: INPUT,
    intended,
    progress: { completed_work: 100, total_work: 100 as const },
    provider_snapshot: null,
    resolved_capability: { selection: INPUT.selection, source: "direct" as const },
    schema_version: 1 as const,
    task_id: TASK_ID,
    warnings: [],
    workspace_path: `workspaces/${TASK_ID}`,
  };
}

describe("Image-to-Video definition", () => {
  it("declares one strict five-step pipeline in exact order", () => {
    const definition = createImageToVideoDefinition();
    expect(definition.id).toBe("image-to-video");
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

  it("creates the exact null-initial context and rejects output before finalization", async () => {
    const definition = createImageToVideoDefinition();
    const context = await definition.createContext(INPUT, {
      emitProgress: async () => undefined,
      taskId: TASK_ID,
    });
    expect(context).toEqual({
      candidate: null,
      final_video: null,
      input: INPUT,
      intended: null,
      progress: { completed_work: 0, total_work: 100 },
      provider_snapshot: null,
      resolved_capability: null,
      schema_version: 1,
      task_id: TASK_ID,
      warnings: [],
      workspace_path: `workspaces/${TASK_ID}`,
    });
    expect(Object.isFrozen(context)).toBe(true);
    expect(Object.isFrozen(context.input.images)).toBe(true);
    await expect(definition.buildResult({
      ...context,
      intended,
      progress: { completed_work: 10, total_work: 100 },
    })).rejects.toBeDefined();
  });

  it("builds the strict first-image output only from finalized state", async () => {
    await expect(createImageToVideoDefinition().buildResult(finalizedContext()))
      .resolves.toEqual({
        final_video: FINAL_VIDEO,
        first_image: FIRST_IMAGE,
        ignored_image_count: 1,
        pipeline: { id: "image-to-video", version: "1.0.0" },
        prompt: "Slow camera push-in",
        schema_version: 1,
        selected_image_count: 2,
        selection: INPUT.selection,
        task_id: TASK_ID,
        warnings: [],
      });
  });

  it("binds every checkpoint to the captured provider snapshot", async () => {
    const trace = {
      provider_snapshot_id: `provider_snapshot_${"a".repeat(64)}` as const,
      provider_snapshot_sha256: "a".repeat(64),
    };
    const definition = createImageToVideoDefinition({ provider_snapshot: trace });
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

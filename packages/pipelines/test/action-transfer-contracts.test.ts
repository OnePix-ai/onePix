import { createActionTransferInput } from "@onepix/application";
import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";
import {
  actionTransferContextSchema,
  actionTransferOutputSchema,
  actionTransferProgress,
  createActionTransferIntendedVideo,
  parseActionTransferFinalizedContext,
  parseActionTransferGeneratedContext,
  parseActionTransferInitialContext,
  parseActionTransferPublishedContext,
  parseActionTransferResolvedContext,
  parseActionTransferSetupContext,
  type ActionTransferCapabilityResolveRequest,
  type ActionTransferGenerationRequest,
  type ActionTransferMediaInspectionRequest,
  type ActionTransferPublicationRequest,
  type ActionTransferServices,
} from "@onepix/pipelines";
import { describe, expect, expectTypeOf, it } from "vitest";

const TASK_ID = "task_action_transfer_pipeline";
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
const SELECTION = {
  model_id: "wan2.7-videoedit",
  profile_id: "provider_profile_01j00000000000000000000001",
  provider_id: "dashscope",
};
const INPUT = createActionTransferInput({
  character_image: CHARACTER_IMAGE,
  parameters: { resolution: "1080P" },
  prompt: "  Match the reference dance  ",
  reference_video: REFERENCE_VIDEO,
  schema_version: 2,
  selection: SELECTION,
});
const PROVIDER_SNAPSHOT = {
  provider_snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
  provider_snapshot_sha256: "a".repeat(64),
};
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

function artifact(id: string, kind: "audio" | "image" | "video", digest: string) {
  return artifactRefSchema.parse({
    digest: digest.repeat(64),
    id,
    kind,
    schema_version: 1,
    task_id: TASK_ID,
  });
}

function initialContext() {
  return {
    candidate: null,
    final_video: null,
    input: INPUT,
    intended: null,
    progress: { completed_work: 0, total_work: 100 },
    provider_snapshot: PROVIDER_SNAPSHOT,
    reference_window_seconds: null,
    resolved_capability: null,
    schema_version: 1 as const,
    task_id: TASK_ID,
    warnings: [],
    workspace_path: `workspaces/${TASK_ID}`,
  };
}

function completedContexts() {
  const intended = createActionTransferIntendedVideo(TASK_ID);
  const setup = {
    ...initialContext(),
    intended,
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
  const generated = {
    ...resolved,
    candidate: artifact(`art_${"0".repeat(24)}ca`, "video", "3"),
    progress: actionTransferProgress(85),
  };
  const published = {
    ...generated,
    final_video: {
      artifact: artifact(intended.artifact.id, "video", "3"),
      path: intended.path,
      probe: VIDEO_PROBE,
      size: 8_192,
    },
    progress: actionTransferProgress(95),
  };
  const finalized = { ...published, progress: actionTransferProgress(100) };
  return { finalized, generated, published, resolved, setup };
}

describe("Action Transfer pipeline contracts", () => {
  it("accepts only strict task-owned initial state and freezes parsed values", () => {
    const parsed = parseActionTransferInitialContext(initialContext(), {
      taskId: TASK_ID,
    });
    expect(parsed).toEqual(initialContext());
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.input.parameters)).toBe(true);
    expect(() => actionTransferContextSchema.parse({
      ...initialContext(),
      native_path: "/private/reference.mp4",
    })).toThrow();
    expect(() => actionTransferContextSchema.parse({
      ...initialContext(),
      workspace_path: "workspaces/other",
    })).toThrow();
    expect(() => actionTransferContextSchema.parse({
      ...initialContext(),
      input: { ...INPUT, reference_video: { ...REFERENCE_VIDEO, task_id: "task_other" } },
    })).toThrow();
  });

  it("allocates one exact immutable intended final video", () => {
    const intended = createActionTransferIntendedVideo(TASK_ID);
    expect(intended).toEqual({
      artifact: {
        id: `art_${"0".repeat(24)}vi`,
        kind: "video",
        schema_version: 1,
        task_id: TASK_ID,
      },
      path: "video/final.mp4",
    });
    expect(Object.isFrozen(intended)).toBe(true);
    expect(Object.isFrozen(intended.artifact)).toBe(true);
  });

  it("enforces six exact checkpoints and transition-owned fields", () => {
    const states = completedContexts();
    expect(parseActionTransferSetupContext(states.setup, { taskId: TASK_ID }))
      .toEqual(states.setup);
    expect(parseActionTransferResolvedContext(states.resolved, { taskId: TASK_ID }))
      .toEqual(states.resolved);
    expect(parseActionTransferGeneratedContext(states.generated, { taskId: TASK_ID }))
      .toEqual(states.generated);
    expect(parseActionTransferPublishedContext(states.published, { taskId: TASK_ID }))
      .toEqual(states.published);
    expect(parseActionTransferFinalizedContext(states.finalized, { taskId: TASK_ID }))
      .toEqual(states.finalized);

    expect(() => actionTransferContextSchema.parse({
      ...initialContext(),
      reference_window_seconds: 30,
    })).toThrow();
    expect(() => actionTransferContextSchema.parse({
      ...states.setup,
      reference_window_seconds: null,
    })).toThrow();
    expect(() => actionTransferContextSchema.parse({
      ...states.resolved,
      resolved_capability: {
        ...states.resolved.resolved_capability,
        provider_duration_seconds: 0,
      },
    })).toThrow();
    expect(() => actionTransferContextSchema.parse({
      ...states.resolved,
      resolved_capability: {
        ...states.resolved.resolved_capability,
        selection: { ...SELECTION, model_id: "forged" },
      },
    })).toThrow();
    expect(() => actionTransferContextSchema.parse({
      ...states.generated,
      candidate: artifact(`art_${"0".repeat(24)}au`, "audio", "4"),
    })).toThrow();
    expect(() => actionTransferContextSchema.parse({
      ...states.published,
      final_video: { ...states.published.final_video, path: "video/other.mp4" },
    })).toThrow();
  });

  it("publishes strict resources, durations, source, final video, and warning", () => {
    const states = completedContexts();
    const warning = {
      code: "PERSISTENCE_WARNING" as const,
      message: "Action Transfer metadata could not be saved" as const,
      retryable: false,
    };
    const output = {
      character_image: CHARACTER_IMAGE,
      final_video: states.finalized.final_video,
      pipeline: { id: "action-transfer" as const, version: "1.0.0" as const },
      prompt: "Match the reference dance",
      provider_duration_seconds: 10,
      reference_video: REFERENCE_VIDEO,
      reference_window_seconds: 30,
      schema_version: 1 as const,
      selection: SELECTION,
      source: "direct" as const,
      task_id: TASK_ID,
      warnings: [warning],
    };
    expect(actionTransferOutputSchema.parse(output)).toEqual(output);
    expect(() => actionTransferOutputSchema.parse({
      ...output,
      reference_video: { ...REFERENCE_VIDEO, task_id: "task_other" },
    })).toThrow();
    expect(() => actionTransferOutputSchema.parse({
      ...output,
      final_video: { ...output.final_video, path: "video/other.mp4" },
    })).toThrow();
    expect(() => actionTransferOutputSchema.parse({
      ...output,
      warnings: [warning, warning],
    })).toThrow();
  });

  it("exposes exact progress values and focused semantic service ports", () => {
    expect(actionTransferProgress(85)).toEqual({ completed_work: 85, total_work: 100 });
    expect(Object.isFrozen(actionTransferProgress(85))).toBe(true);
    expect(() => actionTransferProgress(84)).toThrow();
    expectTypeOf<keyof ActionTransferServices>().toEqualTypeOf<
      "capabilities" | "clock" | "generation" | "media" | "persistence" | "workspace"
    >();
    expectTypeOf<Parameters<ActionTransferServices["capabilities"]["resolve"]>[0]>()
      .toEqualTypeOf<ActionTransferCapabilityResolveRequest>();
    expectTypeOf<Parameters<ActionTransferServices["generation"]["generate"]>[0]>()
      .toEqualTypeOf<ActionTransferGenerationRequest>();
    expectTypeOf<Parameters<ActionTransferServices["media"]["inspectInputs"]>[0]>()
      .toEqualTypeOf<ActionTransferMediaInspectionRequest>();
    expectTypeOf<Parameters<ActionTransferServices["media"]["publishFinal"]>[0]>()
      .toEqualTypeOf<ActionTransferPublicationRequest>();
  });
});

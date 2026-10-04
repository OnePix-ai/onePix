import { createImageToVideoInput } from "@onepix/application";
import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";
import {
  createImageToVideoIntendedVideo,
  imageToVideoContextSchema,
  imageToVideoOutputSchema,
  imageToVideoProgress,
  parseImageToVideoFinalizedContext,
  parseImageToVideoGeneratedContext,
  parseImageToVideoInitialContext,
  parseImageToVideoPublishedContext,
  parseImageToVideoResolvedContext,
  parseImageToVideoSetupContext,
  type ImageToVideoCapabilityResolveRequest,
  type ImageToVideoGenerationRequest,
  type ImageToVideoImageCheckRequest,
  type ImageToVideoPublicationRequest,
  type ImageToVideoServices,
} from "@onepix/pipelines";
import { describe, expect, expectTypeOf, it } from "vitest";

const TASK_ID = "task_image_to_video_pipeline";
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
const SELECTION = {
  model_id: "wan2.7-i2v-2026-04-25",
  profile_id: "provider_profile_01j00000000000000000000001",
  provider_id: "dashscope",
};
const INPUT = createImageToVideoInput({
  images: [FIRST_IMAGE, IGNORED_IMAGE],
  parameters: {},
  prompt: "  Slow camera push-in  ",
  schema_version: 2,
  selection: SELECTION,
});
const PROVIDER_SNAPSHOT = {
  provider_snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
  provider_snapshot_sha256: "a".repeat(64),
};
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

function initialContext() {
  return {
    candidate: null,
    final_video: null,
    input: INPUT,
    intended: null,
    progress: { completed_work: 0, total_work: 100 },
    provider_snapshot: PROVIDER_SNAPSHOT,
    resolved_capability: null,
    schema_version: 1 as const,
    task_id: TASK_ID,
    warnings: [],
    workspace_path: `workspaces/${TASK_ID}`,
  };
}

function artifact(id: string, kind: "audio" | "image" | "video", digest: string) {
  return artifactRefSchema.parse({
    digest: digest.repeat(64),
    id,
    kind,
    schema_version: 1,
    task_id: TASK_ID,
  });
}

function completedContexts() {
  const intended = createImageToVideoIntendedVideo(TASK_ID);
  const setup = {
    ...initialContext(),
    intended,
    progress: { completed_work: 10, total_work: 100 },
  };
  const resolved = {
    ...setup,
    progress: { completed_work: 20, total_work: 100 },
    resolved_capability: { selection: SELECTION, source: "direct" as const },
  };
  const generated = {
    ...resolved,
    candidate: artifact(`art_${"0".repeat(24)}ca`, "video", "3"),
    progress: { completed_work: 85, total_work: 100 },
  };
  const published = {
    ...generated,
    final_video: {
      artifact: artifact(intended.artifact.id, "video", "3"),
      path: intended.path,
      probe: VIDEO_PROBE,
      size: 8_192,
    },
    progress: { completed_work: 95, total_work: 100 },
  };
  const finalized = {
    ...published,
    progress: { completed_work: 100, total_work: 100 },
  };
  return { finalized, generated, published, resolved, setup };
}

describe("Image-to-Video pipeline contracts", () => {
  it("accepts only strict task-owned checkpoint state and freezes parsed state", () => {
    const parsed = parseImageToVideoInitialContext(initialContext(), {
      taskId: TASK_ID,
    });
    expect(parsed).toEqual(initialContext());
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.input.images)).toBe(true);
    expect(() => imageToVideoContextSchema.parse({
      ...initialContext(),
      native_path: "/private/first.png",
    })).toThrow();
    expect(() => parseImageToVideoInitialContext({
      ...initialContext(),
      progress: { completed_work: 10, total_work: 100 },
    }, { taskId: TASK_ID })).toThrow();
    expect(() => imageToVideoContextSchema.parse({
      ...initialContext(),
      input: {
        ...INPUT,
        images: [{ ...FIRST_IMAGE, task_id: "task_other" }],
      },
    })).toThrow();
  });

  it("allocates one exact immutable intended final video", () => {
    const intended = createImageToVideoIntendedVideo(TASK_ID);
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

  it("enforces the six exact monotonic states and capability identity", () => {
    const states = completedContexts();
    expect(parseImageToVideoSetupContext(states.setup, { taskId: TASK_ID }))
      .toEqual(states.setup);
    expect(parseImageToVideoResolvedContext(states.resolved, { taskId: TASK_ID }))
      .toEqual(states.resolved);
    expect(parseImageToVideoGeneratedContext(states.generated, { taskId: TASK_ID }))
      .toEqual(states.generated);
    expect(parseImageToVideoPublishedContext(states.published, { taskId: TASK_ID }))
      .toEqual(states.published);
    expect(parseImageToVideoFinalizedContext(states.finalized, { taskId: TASK_ID }))
      .toEqual(states.finalized);
    expect(() => imageToVideoContextSchema.parse({
      ...states.resolved,
      resolved_capability: {
        selection: { ...SELECTION, model_id: "forged" },
        source: "direct",
      },
    })).toThrow();
    expect(() => imageToVideoContextSchema.parse({
      ...states.generated,
      candidate: artifact(`art_${"0".repeat(24)}au`, "audio", "5"),
    })).toThrow();
    expect(() => parseImageToVideoGeneratedContext({
      ...states.generated,
      progress: { completed_work: 84, total_work: 100 },
    }, { taskId: TASK_ID })).toThrow();
  });

  it("requires exact measured final publication and positive video duration", () => {
    const states = completedContexts();
    expect(() => imageToVideoContextSchema.parse({
      ...states.published,
      final_video: { ...states.published.final_video, path: "video/other.mp4" },
    })).toThrow();
    expect(() => imageToVideoContextSchema.parse({
      ...states.published,
      final_video: {
        ...states.published.final_video,
        probe: { ...VIDEO_PROBE, format: { ...VIDEO_PROBE.format, duration: 0 } },
      },
    })).toThrow();
    expect(() => imageToVideoContextSchema.parse({
      ...states.published,
      final_video: {
        ...states.published.final_video,
        artifact: artifact(`art_${"0".repeat(24)}xx`, "video", "6"),
      },
    })).toThrow();
  });

  it("publishes strict counts, first-image identity, selection, and bounded warnings", () => {
    const states = completedContexts();
    const warning = {
      code: "PERSISTENCE_WARNING" as const,
      message: "Image-to-Video metadata could not be saved" as const,
      retryable: false,
    };
    const output = {
      final_video: states.finalized.final_video,
      first_image: FIRST_IMAGE,
      ignored_image_count: 1,
      pipeline: { id: "image-to-video" as const, version: "1.0.0" as const },
      prompt: "Slow camera push-in",
      schema_version: 1 as const,
      selected_image_count: 2,
      selection: SELECTION,
      task_id: TASK_ID,
      warnings: [warning],
    };
    expect(imageToVideoOutputSchema.parse(output)).toEqual(output);
    expect(() => imageToVideoOutputSchema.parse({
      ...output,
      ignored_image_count: 0,
    })).toThrow();
    expect(() => imageToVideoOutputSchema.parse({
      ...output,
      first_image: { ...IGNORED_IMAGE, task_id: "task_other" },
    })).toThrow();
    expect(() => imageToVideoOutputSchema.parse({
      ...output,
      warnings: [warning, warning],
    })).toThrow();
    expect(() => parseImageToVideoFinalizedContext(states.published, {
      taskId: TASK_ID,
    })).toThrow();
  });

  it("exposes focused semantic service ports", () => {
    expectTypeOf<keyof ImageToVideoServices>().toEqualTypeOf<
      "capabilities" | "clock" | "generation" | "media" | "persistence" | "workspace"
    >();
    expectTypeOf<Parameters<ImageToVideoServices["capabilities"]["resolve"]>[0]>()
      .toEqualTypeOf<ImageToVideoCapabilityResolveRequest>();
    expectTypeOf<Parameters<ImageToVideoServices["generation"]["generate"]>[0]>()
      .toEqualTypeOf<ImageToVideoGenerationRequest>();
    expectTypeOf<Parameters<ImageToVideoServices["media"]["assertImage"]>[0]>()
      .toEqualTypeOf<ImageToVideoImageCheckRequest>();
    expectTypeOf<Parameters<ImageToVideoServices["media"]["publishFinal"]>[0]>()
      .toEqualTypeOf<ImageToVideoPublicationRequest>();
  });

  it("exposes five exact frozen non-overlapping progress bands", () => {
    expect(imageToVideoProgress).toEqual({
      finalize: [95, 100],
      generate_video: [20, 85],
      resolve_capability: [10, 20],
      setup_environment: [0, 10],
      verify_and_publish: [85, 95],
    });
    const endpoints = Object.values(imageToVideoProgress).flat().sort((a, b) => a - b);
    expect(endpoints).toEqual([0, 10, 10, 20, 20, 85, 85, 95, 95, 100]);
    expect(Object.isFrozen(imageToVideoProgress)).toBe(true);
    expect(Object.values(imageToVideoProgress).every(Object.isFrozen)).toBe(true);
  });
});

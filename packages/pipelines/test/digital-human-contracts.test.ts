import { createDigitalHumanInput } from "@onepix/application";
import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";
import {
  createDigitalHumanIntendedArtifacts,
  digitalHumanContextSchema,
  digitalHumanOutputSchema,
  digitalHumanProgress,
  parseDigitalHumanFinalizedContext,
  parseDigitalHumanInitialContext,
  parseDigitalHumanNarratedContext,
  parseDigitalHumanPresentedContext,
  parseDigitalHumanScriptedContext,
  parseDigitalHumanSetupContext,
  parseDigitalHumanVideoContext,
} from "@onepix/pipelines";
import { describe, expect, it } from "vitest";

const TASK_ID = "task_digital_human_pipeline";
const character = resourceRefSchema.parse({
  digest: "1".repeat(64),
  id: `res_${"0".repeat(25)}1`,
  schema_version: 1,
  task_id: TASK_ID,
});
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
const input = createDigitalHumanInput({
  character,
  mode: "custom",
  schema_version: 2,
  script: "One exact narration.",
  speech: { mode: "direct", selection: SPEECH_SELECTION },
  text_selection: TEXT_SELECTION,
  video: { selection: VIDEO_SELECTION },
});

const audioProbe = {
  format: { duration: 3, format_name: "mp3" },
  streams: [{
    channels: 1,
    codec_name: "mp3",
    codec_type: "audio" as const,
    sample_rate: 48_000,
  }],
};
const videoProbe = {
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

function initialContext() {
  return {
    final_probe: null,
    input,
    intended: null,
    narration: null,
    presenter: null,
    progress: { completed_work: 0, total_work: 100 },
    provider_snapshot: null,
    resolved_script: null,
    schema_version: 1 as const,
    task_id: TASK_ID,
    video: null,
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
  const intended = createDigitalHumanIntendedArtifacts(TASK_ID);
  const setup = {
    ...initialContext(),
    intended,
    progress: { completed_work: 10, total_work: 100 },
  };
  const scripted = {
    ...setup,
    progress: { completed_work: 25, total_work: 100 },
    resolved_script: "One exact narration.",
  };
  const presenter = {
    ...scripted,
    presenter: {
      artifact: artifact(intended.presenter.artifact.id, "image", "2"),
      path: intended.presenter.path,
      size: 1_024,
    },
    progress: { completed_work: 50, total_work: 100 },
  };
  const narration = {
    ...presenter,
    narration: {
      artifact: artifact(intended.narration.artifact.id, "audio", "3"),
      path: intended.narration.path,
      probe: audioProbe,
      size: 2_048,
    },
    progress: { completed_work: 70, total_work: 100 },
  };
  const video = {
    ...narration,
    progress: { completed_work: 95, total_work: 100 },
    video: {
      artifact: artifact(intended.video.artifact.id, "video", "4"),
      path: intended.video.path,
      probe: videoProbe,
      size: 8_192,
    },
  };
  const finalized = {
    ...video,
    final_probe: videoProbe,
    progress: { completed_work: 100, total_work: 100 },
  };
  return { finalized, narration, presenter, scripted, setup, video };
}

describe("Digital Human pipeline state", () => {
  it("accepts only the strict null-initial context", () => {
    const context = parseDigitalHumanInitialContext(initialContext(), {
      taskId: TASK_ID,
    });
    expect(context).toEqual(initialContext());
    expect(() => digitalHumanContextSchema.parse({
      ...initialContext(),
      output_path: "/tmp/final.mp4",
    })).toThrow();
    expect(() => parseDigitalHumanInitialContext({
      ...initialContext(),
      resolved_script: "too early",
    }, { taskId: TASK_ID })).toThrow();
  });

  it("allocates exact task-owned intended identities and publication paths", () => {
    expect(createDigitalHumanIntendedArtifacts(TASK_ID)).toEqual({
      narration: {
        artifact: {
          id: `art_${"0".repeat(24)}na`,
          kind: "audio",
          schema_version: 1,
          task_id: TASK_ID,
        },
        path: "audio/narration.wav",
      },
      presenter: {
        artifact: {
          id: `art_${"0".repeat(24)}pr`,
          kind: "image",
          schema_version: 1,
          task_id: TASK_ID,
        },
        path: "images/presenter.png",
      },
      video: {
        artifact: {
          id: `art_${"0".repeat(24)}vi`,
          kind: "video",
          schema_version: 1,
          task_id: TASK_ID,
        },
        path: "video/final.mp4",
      },
    });
    const invalid = completedContexts().setup;
    expect(() => digitalHumanContextSchema.parse({
      ...invalid,
      intended: {
        ...invalid.intended,
        video: { ...invalid.intended.video, path: "video/other.mp4" },
      },
    })).toThrow();
  });

  it("enforces exact monotonic transition totals and publication identity", () => {
    const states = completedContexts();
    expect(parseDigitalHumanSetupContext(states.setup, { taskId: TASK_ID }))
      .toEqual(states.setup);
    expect(parseDigitalHumanScriptedContext(states.scripted, { taskId: TASK_ID }))
      .toEqual(states.scripted);
    expect(parseDigitalHumanPresentedContext(states.presenter, { taskId: TASK_ID }))
      .toEqual(states.presenter);
    expect(parseDigitalHumanNarratedContext(states.narration, { taskId: TASK_ID }))
      .toEqual(states.narration);
    expect(parseDigitalHumanVideoContext(states.video, { taskId: TASK_ID }))
      .toEqual(states.video);
    expect(parseDigitalHumanFinalizedContext(states.finalized, { taskId: TASK_ID }))
      .toEqual(states.finalized);
    expect(() => parseDigitalHumanNarratedContext({
      ...states.narration,
      progress: { completed_work: 69, total_work: 100 },
    }, { taskId: TASK_ID })).toThrow();
    expect(() => digitalHumanContextSchema.parse({
      ...states.presenter,
      presenter: {
        ...states.presenter.presenter,
        artifact: artifact(`art_${"0".repeat(24)}xx`, "image", "5"),
      },
    })).toThrow();
  });

  it("publishes output only from a finalized state with ordered safe warnings", () => {
    const states = completedContexts();
    expect(() => parseDigitalHumanFinalizedContext(states.video, {
      taskId: TASK_ID,
    })).toThrow();
    const warning = {
      code: "PERSISTENCE_WARNING" as const,
      message: "Digital Human metadata could not be saved" as const,
      retryable: false,
    };
    const output = {
      final_video: states.finalized.video,
      mode: "custom" as const,
      narration: states.finalized.narration,
      pipeline: { id: "digital-human" as const, version: "1.0.0" as const },
      presenter: states.finalized.presenter,
      resolved_script: states.finalized.resolved_script,
      schema_version: 1 as const,
      task_id: TASK_ID,
      warnings: [warning],
    };
    expect(digitalHumanOutputSchema.parse(output)).toEqual(output);
    expect(() => digitalHumanOutputSchema.parse({
      ...output,
      warnings: [warning, warning],
    })).toThrow();
    expect(() => digitalHumanOutputSchema.parse({
      ...output,
      final_video: { ...output.final_video, artifact: output.presenter.artifact },
    })).toThrow();
  });

  it("exposes the six exact non-overlapping progress bands", () => {
    expect(digitalHumanProgress).toEqual({
      compose_presenter: [25, 50],
      finalize: [95, 100],
      generate_talking_video: [70, 95],
      resolve_script: [10, 25],
      setup_environment: [0, 10],
      synthesize_speech: [50, 70],
    });
    const bands = Object.values(digitalHumanProgress);
    expect(bands[0]?.[0]).toBe(25);
    expect(new Set(bands.flat()).size).toBe(7);
    expect(Object.isFrozen(digitalHumanProgress)).toBe(true);
  });
});

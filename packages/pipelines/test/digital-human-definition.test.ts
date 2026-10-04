import { createDigitalHumanInput } from "@onepix/application";
import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";
import {
  createDigitalHumanDefinition,
  createDigitalHumanIntendedArtifacts,
  validatePipelineDefinition,
} from "@onepix/pipelines";
import { describe, expect, it } from "vitest";

const TASK_ID = "task_digital_human_definition";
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
  character: resourceRefSchema.parse({
    digest: "1".repeat(64),
    id: `res_${"0".repeat(25)}1`,
    schema_version: 1,
    task_id: TASK_ID,
  }),
  mode: "custom",
  schema_version: 2,
  script: "Definition narration.",
  speech: { mode: "direct", selection: SPEECH_SELECTION },
  text_selection: TEXT_SELECTION,
  video: { selection: VIDEO_SELECTION },
});
const intended = createDigitalHumanIntendedArtifacts(TASK_ID);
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
    { channels: 1, codec_name: "aac", codec_type: "audio" as const, sample_rate: 48_000 },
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

function published(id: string, kind: "audio" | "image" | "video", digest: string) {
  return artifactRefSchema.parse({
    digest: digest.repeat(64),
    id,
    kind,
    schema_version: 1,
    task_id: TASK_ID,
  });
}

function finalizedContext() {
  return {
    final_probe: videoProbe,
    input,
    intended,
    narration: {
      artifact: published(intended.narration.artifact.id, "audio", "2"),
      path: intended.narration.path,
      probe: audioProbe,
      size: 2_048,
    },
    presenter: {
      artifact: published(intended.presenter.artifact.id, "image", "3"),
      path: intended.presenter.path,
      size: 1_024,
    },
    progress: { completed_work: 100, total_work: 100 as const },
    provider_snapshot: null,
    resolved_script: "Definition narration.",
    schema_version: 1 as const,
    task_id: TASK_ID,
    video: {
      artifact: published(intended.video.artifact.id, "video", "4"),
      path: intended.video.path,
      probe: videoProbe,
      size: 8_192,
    },
    warnings: [],
    workspace_path: `workspaces/${TASK_ID}`,
  };
}

describe("Digital Human definition", () => {
  it("declares one strict six-step pipeline in exact order", () => {
    const definition = createDigitalHumanDefinition();
    expect(definition.id).toBe("digital-human");
    expect(definition.version).toBe("1.0.0");
    expect(definition.steps.map(({ id }) => id)).toEqual([
      "setup_environment",
      "resolve_script",
      "compose_presenter",
      "synthesize_speech",
      "generate_talking_video",
      "finalize",
    ]);
    expect(definition.steps.every(({ version }) => version === "1.0.0")).toBe(true);
    expect(() => validatePipelineDefinition(definition)).not.toThrow();
  });

  it("creates the exact null-initial context and rejects output before finalization", async () => {
    const definition = createDigitalHumanDefinition();
    const context = await definition.createContext(input, {
      emitProgress: async () => undefined,
      taskId: TASK_ID,
    });
    expect(context).toEqual({
      final_probe: null,
      input,
      intended: null,
      narration: null,
      presenter: null,
      progress: { completed_work: 0, total_work: 100 },
      provider_snapshot: null,
      resolved_script: null,
      schema_version: 1,
      task_id: TASK_ID,
      video: null,
      warnings: [],
      workspace_path: `workspaces/${TASK_ID}`,
    });
    await expect(definition.buildResult({
      ...context,
      intended,
      progress: { completed_work: 10, total_work: 100 },
    })).rejects.toBeDefined();
  });

  it("builds the strict output from only the finalized context", async () => {
    const definition = createDigitalHumanDefinition();
    await expect(definition.buildResult(finalizedContext())).resolves.toEqual({
      final_video: finalizedContext().video,
      mode: "custom",
      narration: finalizedContext().narration,
      pipeline: { id: "digital-human", version: "1.0.0" },
      presenter: finalizedContext().presenter,
      resolved_script: "Definition narration.",
      schema_version: 1,
      task_id: TASK_ID,
      warnings: [],
    });
  });

  it("binds checkpoint parsing to the captured provider snapshot", async () => {
    const trace = {
      provider_snapshot_id: `provider_snapshot_${"a".repeat(64)}` as const,
      provider_snapshot_sha256: "a".repeat(64),
    };
    const definition = createDigitalHumanDefinition({ provider_snapshot: trace });
    const context = await definition.createContext(input, {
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

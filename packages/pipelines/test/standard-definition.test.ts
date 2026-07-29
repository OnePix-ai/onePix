import { describe, expect, it } from "vitest";

import { createStandardInput } from "@onepix/application";
import {
  artifactRefSchema,
  pipelineStages,
  templateBundleRefSchema,
} from "@onepix/domain";
import {
  canonicalVideo,
  type MediaJob,
  type NormalizedProbe,
} from "@onepix/media";

import {
  createStandardDefinition,
  PipelineRunner,
  PipelineRegistry,
  standardOutputSchema,
  type PipelineCheckpointV1,
  type StandardServices,
} from "../src/index.js";

const TASK_ID = "task_standard";
const template = templateBundleRefSchema.parse({
  digest: "a".repeat(64),
  id: "onepix.1080x1920.image-default",
  version: "1.0.0",
});
const NOW = "2026-07-26T10:11:12.000Z";
const PROVIDER_TRACE = Object.freeze({
  provider_snapshot_id: `provider_snapshot_${"b".repeat(64)}` as const,
  provider_snapshot_sha256: "b".repeat(64),
});
const finalizedStateFailure = {
  code: "WORKFLOW_FAILED",
  message: "Standard finalized state is invalid",
  retryable: false,
} as const;

function audioProbe(duration: number): NormalizedProbe {
  return {
    format: { duration, format_name: "wav" },
    streams: [{
      channels: 1,
      codec_name: "pcm_s16le",
      codec_type: "audio",
      sample_rate: 48_000,
    }],
  };
}

function videoProbe(duration: number): NormalizedProbe {
  return {
    format: {
      duration,
      format_name: "mov,mp4,m4a,3gp,3g2,mj2",
    },
    streams: [
      {
        channels: 1,
        codec_name: canonicalVideo.audioCodec,
        codec_type: "audio",
        sample_rate: canonicalVideo.audioRate,
      },
      {
        codec_name: "h264",
        codec_type: "video",
        height: 1920,
        pixel_format: canonicalVideo.pixelFormat,
        r_frame_rate: "30/1",
        width: 1080,
      },
    ],
  };
}

function artifact(
  suffix: string,
  kind: "audio" | "image" | "video",
) {
  return artifactRefSchema.parse({
    digest: suffix.charCodeAt(0).toString(16).padStart(64, "0"),
    id: `art_${suffix.padStart(26, "0")}`,
    kind,
    schema_version: 1,
    task_id: TASK_ID,
  });
}

function definitionHarness(workspaceFailures = 0) {
  const calls: string[] = [];
  const checkpoints: PipelineCheckpointV1[] = [];
  const events: Array<{ readonly stage?: string; readonly type: string }> = [];
  const sleeps: number[] = [];
  const traces: Array<{ readonly name?: string; readonly stage?: string }> = [];
  let prepareAttempts = 0;
  let resumeCheckpoint: PipelineCheckpointV1 | undefined;
  const publish = (
    job: Extract<MediaJob, { readonly kind: "concat" | "mixBgm" }>,
    digest: string,
  ) => ({
    artifact: artifactRefSchema.parse({ ...job.output, digest }),
    path: `media/${job.output.id}.mp4`,
    probe: videoProbe(
      (job.kind === "concat" ? job.duration_ms : job.timeline_ms) / 1_000,
    ),
    size: job.kind === "concat" ? 900 : 1_200,
  });
  const services: StandardServices = {
    assets: {
      cancelWorkflow: async () => {
        throw new Error("Unexpected workflow cancellation");
      },
      collectWorkflow: async () => {
        throw new Error("Unexpected workflow collection");
      },
      generateImage: async () => {
        throw new Error("Unexpected image generation");
      },
      generateVideo: async () => {
        throw new Error("Unexpected video generation");
      },
      async publishStatic() {
        calls.push("assets.publishStatic");
        const composed = artifact("co", "image");
        return {
          artifact: composed,
          image_summary: {
            has_alpha: false,
            height: 1920,
            sha256: composed.digest,
            width: 1080,
          },
          path: "frames/0/composed.png",
          size: 200,
        };
      },
      render: async () => {
        throw new Error("Unexpected dynamic render");
      },
      submitWorkflow: async () => {
        throw new Error("Unexpected workflow submission");
      },
      async synthesizeSpeech() {
        calls.push("assets.synthesizeSpeech");
        return {
          artifact: artifact("sp", "audio"),
          path: "frames/0/speech.wav",
          probe: audioProbe(1),
          size: 100,
        };
      },
    },
    capabilities: {
      async resolve() {
        calls.push("capabilities.resolve");
        return {
          adapter: { id: "onepix-local", version: "1.0.0" },
          execution: "direct",
          media_kind: "audio",
          registry_identity: null,
          runninghub_eligible: false,
          selection: null,
          supports_cancel: false,
        };
      },
    },
    clock: { now: () => new Date(NOW) },
    content: {
      narrations: async () => {
        throw new Error("Unexpected generated narrations");
      },
      title: async () => {
        throw new Error("Unexpected generated title");
      },
      visualPrompts: async () => {
        throw new Error("Unexpected generated prompts");
      },
    },
    media: {
      async concat(job) {
        calls.push("media.concat");
        return publish(job, "c".repeat(64));
      },
      async mixBgm(job) {
        calls.push("media.mixBgm");
        return publish(job, "d".repeat(64));
      },
      async probe(ref) {
        calls.push(`media.probe:${ref.id}`);
        return videoProbe(1);
      },
      async segment(job) {
        calls.push("media.segment");
        return {
          artifact: artifactRefSchema.parse({
            ...job.output,
            digest: "b".repeat(64),
          }),
          path: "frames/0/segment.mp4",
          probe: videoProbe(1),
          size: 400,
        };
      },
    },
    persistence: {
      async saveMetadata() {
        calls.push("persistence.saveMetadata");
      },
      async saveStoryboard() {
        calls.push("persistence.saveStoryboard");
      },
    },
    templates: {
      async describe() {
        calls.push("templates.describe");
        return {
          bundle: template,
          canvas: { height: 1920, width: 1080 },
          category: "static",
          compatible_resource_fields: [],
          default_parameters: {},
          frame_template: "template.1080x1920.default",
          media_workflow: null,
          visual_prompt_prefix: "",
        };
      },
    },
    workspace: {
      async prepare() {
        calls.push("workspace.prepare");
        prepareAttempts += 1;
        if (prepareAttempts <= workspaceFailures) {
          throw {
            code: "WORKFLOW_FAILED",
            message: "Temporary workspace failure",
            retryable: true,
          };
        }
      },
    },
  };
  const runner = new PipelineRunner({
    checkpointStore: {
      load: async () => resumeCheckpoint,
      remove: async () => {
        calls.push("checkpoint.remove");
      },
      save: async (checkpoint) => {
        checkpoints.push(checkpoint);
      },
    },
    clock: services.clock,
    pipelineEventSink: {
      emit: async (event) => {
        events.push(event);
      },
    },
    requestHasher: { hash: async () => "a".repeat(64) },
    sleeper: {
      sleep: async (delay) => {
        sleeps.push(delay);
      },
    },
    traceSink: {
      emit: async (trace) => {
        traces.push(trace);
      },
    },
  });
  const input = createStandardInput({
    mode: "fixed",
    schema_version: 1,
    split_mode: "line",
    text: "Definition fixture.",
    title: "Definition",
  }, { defaultTemplate: template });
  return {
    calls,
    checkpoints,
    events,
    input,
    runner,
    services,
    setResumeCheckpoint(checkpoint: PipelineCheckpointV1) {
      resumeCheckpoint = checkpoint;
    },
    sleeps,
    traces,
  };
}

describe("Standard definition", () => {
  it("defines exact standard@1.0.0 identity, versions, and eight-stage order", () => {
    const definition = createStandardDefinition();

    expect({
      id: definition.id,
      version: definition.version,
    }).toEqual({ id: "standard", version: "1.0.0" });
    expect(definition.steps.map(({ id }) => id)).toEqual(pipelineStages);
    expect(definition.steps.map(({ version }) => version))
      .toEqual(pipelineStages.map(() => "1.0.0"));
    expect(Object.isFrozen(definition)).toBe(true);
    expect(Object.isFrozen(definition.steps)).toBe(true);
    expect(definition.steps.every((step) => Object.isFrozen(step))).toBe(true);
    expect(
      definition.steps.every(({ retryPolicy }) =>
        Object.isFrozen(retryPolicy)
      ),
    ).toBe(true);
  });

  it("creates a strict Standard-safe initial context from normalized input", async () => {
    const definition = createStandardDefinition();
    const input = createStandardInput({
      mode: "fixed",
      schema_version: 1,
      text: "Definition fixture.",
    }, { defaultTemplate: template });
    const context = await definition.createContext(input, {
      emitProgress: async () => undefined,
      taskId: TASK_ID,
    });

    expect(context).toMatchObject({
      final_probe: null,
      final_video: null,
      input,
      inventory: [],
      provider_snapshot: null,
      schema_version: 1,
      task_id: TASK_ID,
      template: null,
      template_category: null,
      warnings: [],
      workspace_path: `workspaces/${TASK_ID}`,
    });
    await expect(definition.createContext(
      { ...input, absolute_output: "/private/final.mp4" } as never,
      { emitProgress: async () => undefined, taskId: TASK_ID },
    )).rejects.toThrow();
  });

  it("writes one strict frozen Provider snapshot trace into the initial context", async () => {
    const definition = createStandardDefinition({
      provider_snapshot: PROVIDER_TRACE,
    });
    const input = createStandardInput({
      mode: "fixed",
      schema_version: 1,
      text: "Provider trace fixture.",
    }, { defaultTemplate: template });

    const context = await definition.createContext(input, {
      emitProgress: async () => undefined,
      taskId: TASK_ID,
    });

    expect(context.provider_snapshot).toEqual(PROVIDER_TRACE);
    expect(Object.isFrozen(context.provider_snapshot)).toBe(true);
    expect(() => createStandardDefinition({
      provider_snapshot: {
        ...PROVIDER_TRACE,
        provider_snapshot_sha256: "c".repeat(64),
      },
    })).toThrow();
    expect(() => createStandardDefinition({
      provider_snapshot: {
        ...PROVIDER_TRACE,
        unsafe: "not allowed",
      } as never,
    })).toThrow();
  });

  it.each([
    {
      checkpointTrace: null,
      definitionTrace: PROVIDER_TRACE,
      name: "null",
      sourceTrace: PROVIDER_TRACE,
    },
    {
      checkpointTrace: {
        provider_snapshot_id: `provider_snapshot_${"c".repeat(64)}` as const,
        provider_snapshot_sha256: "c".repeat(64),
      },
      definitionTrace: PROVIDER_TRACE,
      name: "a valid different snapshot",
      sourceTrace: PROVIDER_TRACE,
    },
    {
      checkpointTrace: PROVIDER_TRACE,
      definitionTrace: null,
      name: "a Provider snapshot in a no-argument fixture",
      sourceTrace: null,
    },
  ])("rejects $name when resuming a trace-bound checkpoint", async ({
    checkpointTrace,
    definitionTrace,
    sourceTrace,
  }) => {
    const harness = definitionHarness();
    const sourceDefinition = sourceTrace === null
      ? createStandardDefinition()
      : createStandardDefinition({ provider_snapshot: sourceTrace });
    await harness.runner.run({
      definition: sourceDefinition,
      input: harness.input,
      services: harness.services,
      signal: new AbortController().signal,
      taskId: TASK_ID,
    });
    const saved = harness.checkpoints[0]!;
    harness.setResumeCheckpoint({
      ...saved,
      context: {
        ...saved.context,
        provider_snapshot: checkpointTrace,
      },
    });
    const resumeDefinition = definitionTrace === null
      ? createStandardDefinition()
      : createStandardDefinition({ provider_snapshot: definitionTrace });

    await expect(harness.runner.resume({
      definition: resumeDefinition,
      services: harness.services,
      signal: new AbortController().signal,
      taskId: TASK_ID,
    })).rejects.toThrow(
      "Standard checkpoint Provider snapshot does not match definition",
    );
  });

  it("strictly validates buildResult and rejects duplicate registry entries", async () => {
    const definition = createStandardDefinition();
    const registry = new PipelineRegistry([definition]);

    expect(registry.get("standard", "1.0.0")).toBeDefined();
    expect(() => new PipelineRegistry([definition, definition]))
      .toThrow("Duplicate pipeline: standard@1.0.0");
    await expect(definition.buildResult({
      schema_version: 1,
      unsafe: () => "function",
    } as never)).rejects.toEqual(finalizedStateFailure);
  });

  it("runs the actual eight-stage definition through PipelineRunner", async () => {
    const harness = definitionHarness();
    const result = await harness.runner.run({
      definition: createStandardDefinition({
        provider_snapshot: PROVIDER_TRACE,
      }),
      input: harness.input,
      services: harness.services,
      signal: new AbortController().signal,
      taskId: TASK_ID,
    });
    const output = standardOutputSchema.parse(result.output);

    expect(result.completed_stages).toEqual(pipelineStages);
    expect(harness.checkpoints.map(({ completed_stage }) => completed_stage))
      .toEqual(pipelineStages);
    expect(harness.checkpoints.map(({ next_stage }) => next_stage)).toEqual([
      ...pipelineStages.slice(1),
      null,
    ]);
    expect(harness.checkpoints.every(({ context }) =>
      JSON.stringify(context).includes(PROVIDER_TRACE.provider_snapshot_id) &&
      JSON.stringify(context).includes(PROVIDER_TRACE.provider_snapshot_sha256)
    )).toBe(true);
    expect(
      harness.events
        .filter(({ type }) => type === "stage.started")
        .map(({ stage }) => stage),
    ).toEqual(pipelineStages);
    expect(
      harness.events
        .filter(({ type }) => type === "stage.completed")
        .map(({ stage }) => stage),
    ).toEqual(pipelineStages);
    expect(harness.calls).toEqual([
      "workspace.prepare",
      "templates.describe",
      "capabilities.resolve",
      "assets.synthesizeSpeech",
      "assets.publishStatic",
      "media.segment",
      `media.probe:art_${"0".repeat(24)}sg`,
      "media.concat",
      "media.mixBgm",
      `media.probe:${output.final_video.id}`,
      "persistence.saveMetadata",
      "persistence.saveStoryboard",
      "checkpoint.remove",
    ]);
    expect(output).toMatchObject({
      duration_seconds: 1,
      frame_count: 1,
      size_bytes: 1_200,
    });
  });

  it("exercises the wrapper default retry policy and then succeeds", async () => {
    const harness = definitionHarness(1);
    const result = await harness.runner.run({
      definition: createStandardDefinition(),
      input: harness.input,
      services: harness.services,
      signal: new AbortController().signal,
      taskId: TASK_ID,
    });

    expect(result.completed_stages).toEqual(pipelineStages);
    expect(harness.calls.filter((call) => call === "workspace.prepare"))
      .toHaveLength(2);
    expect(harness.calls.filter((call) => call === "templates.describe"))
      .toHaveLength(1);
    expect(harness.sleeps).toEqual([100]);
    expect(
      harness.traces.filter(({ name }) => name === "stage.retry.scheduled"),
    ).toHaveLength(1);
  });
});

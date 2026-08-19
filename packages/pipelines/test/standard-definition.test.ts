import { describe, expect, it } from "vitest";

import {
  createStandardInput,
  recoverStandardInputV1,
  standardSafeJsonRecordSchema,
} from "@onepix/application";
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
const TEXT_SELECTION = {
  model_id: "text-shared",
  profile_id: "provider_profile_01k00000000000000000000001",
  provider_id: "shared-provider",
} as const;
const SPEECH_SELECTION = {
  model_id: "speech-shared",
  profile_id: "provider_profile_01k00000000000000000000002",
  provider_id: "shared-provider",
} as const;
const VISUAL_SELECTION = {
  model_id: "visual-shared",
  profile_id: "provider_profile_01k00000000000000000000003",
  provider_id: "shared-provider",
} as const;

function currentStandardDraft(text: string) {
  return {
    mode: "fixed" as const,
    schema_version: 2 as const,
    speech: { mode: "direct" as const, selection: SPEECH_SELECTION },
    text,
    text_selection: TEXT_SELECTION,
    visual: { mode: "none" as const },
  };
}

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
          selection: SPEECH_SELECTION,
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
    ...currentStandardDraft("Definition fixture."),
    split_mode: "line",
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
  it("resumes through a V2 view without writing recovered identities into the V1 checkpoint input", async () => {
    const profile = (
      profile_id: string,
      model_id: string,
      capability: "image" | "speech" | "text",
    ) => ({
      enabled: true,
      models: [{ capabilities: [capability], model_id, verified: true }],
      profile_id,
      provider_id: "shared-provider",
    });
    const snapshot = {
      defaults: {
        image: VISUAL_SELECTION,
        speech: SPEECH_SELECTION,
        text: TEXT_SELECTION,
      },
      profiles: [
        profile(TEXT_SELECTION.profile_id, TEXT_SELECTION.model_id, "text"),
        profile(SPEECH_SELECTION.profile_id, SPEECH_SELECTION.model_id, "speech"),
        profile(VISUAL_SELECTION.profile_id, VISUAL_SELECTION.model_id, "image"),
      ],
    };
    const definition = createStandardDefinition({
      provider_snapshot: PROVIDER_TRACE,
      recover_legacy_input: (value) => recoverStandardInputV1(value, snapshot, {
        category: "static",
        media_workflow: null,
        workflow_catalog: [],
      }),
    });
    const current = createStandardInput({
      mode: "fixed",
      schema_version: 2,
      speech: { mode: "direct", selection: SPEECH_SELECTION },
      text: "Current input.",
      text_selection: TEXT_SELECTION,
      title: "Legacy checkpoint",
      visual: { mode: "none" },
    }, { defaultTemplate: template });
    const context = await definition.createContext(current, {
      emitProgress: async () => undefined,
      taskId: TASK_ID,
    });
    const legacyInput = {
      ...current,
      schema_version: 1 as const,
      speech: {
        mode: "local" as const,
        reference_audio: null,
        speed: 1.2,
        voice_id: "voice-a",
      },
      visual: {
        max_prompt_words: current.visual.max_prompt_words,
        min_prompt_words: current.visual.min_prompt_words,
      },
    } as Record<string, unknown>;
    delete legacyInput.text_selection;
    const checkpointContext = standardSafeJsonRecordSchema.parse({
      ...context,
      input: legacyInput,
    });
    const before = structuredClone(checkpointContext);

    const recovered = definition.contextSchema.parse(checkpointContext);

    expect(recovered.input).toMatchObject({
      schema_version: 2,
      speech: { mode: "direct", selection: SPEECH_SELECTION },
      text_selection: TEXT_SELECTION,
      visual: { mode: "none" },
    });
    expect(checkpointContext).toEqual(before);
    expect(Object.isFrozen(checkpointContext)).toBe(false);

    const harness = definitionHarness();
    let runtimeSpeechSelection: unknown;
    const synthesizeSpeech = harness.services.assets.synthesizeSpeech;
    harness.services.assets.synthesizeSpeech = async (request, signal) => {
      runtimeSpeechSelection = request.selection;
      return synthesizeSpeech(request, signal);
    };
    harness.setResumeCheckpoint({
      completed_stage: null,
      context: checkpointContext,
      external_task_refs: {},
      next_stage: "setup_environment",
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      request_sha256: "a".repeat(64),
      schema_version: 1,
      task_id: TASK_ID,
      updated_at: NOW,
    });

    await harness.runner.resume({
      definition,
      services: harness.services,
      signal: new AbortController().signal,
      taskId: TASK_ID,
    });

    expect(runtimeSpeechSelection).toEqual(SPEECH_SELECTION);
    expect(harness.checkpoints.length).toBeGreaterThan(0);
    for (const saved of harness.checkpoints) {
      expect(saved.context.input).toEqual(legacyInput);
      expect(JSON.stringify(saved.context.input)).not.toContain("profile_id");
      expect(saved.context.input).toMatchObject({ schema_version: 1 });
    }
    const firstResumeSaveCount = harness.checkpoints.length;
    harness.setResumeCheckpoint(harness.checkpoints[0]!);
    await harness.runner.resume({
      definition,
      services: harness.services,
      signal: new AbortController().signal,
      taskId: TASK_ID,
    });
    for (const saved of harness.checkpoints.slice(firstResumeSaveCount)) {
      expect(saved.context.input).toEqual(legacyInput);
      expect(JSON.stringify(saved.context.input)).not.toContain("profile_id");
    }
    expect(checkpointContext).toEqual(before);
    expect(Object.isFrozen(checkpointContext)).toBe(false);
  });

  it("keeps a new V2 input exact across checkpoint resume publications", async () => {
    const source = definitionHarness();
    const definition = createStandardDefinition({
      provider_snapshot: PROVIDER_TRACE,
    });
    await source.runner.run({
      definition,
      input: source.input,
      services: source.services,
      signal: new AbortController().signal,
      taskId: TASK_ID,
    });
    const savedV2 = source.checkpoints[0]!;
    const resumed = definitionHarness();
    resumed.setResumeCheckpoint(savedV2);

    await resumed.runner.resume({
      definition,
      services: resumed.services,
      signal: new AbortController().signal,
      taskId: TASK_ID,
    });

    expect(resumed.checkpoints.length).toBeGreaterThan(0);
    for (const saved of resumed.checkpoints) {
      expect(saved.context.input).toMatchObject({
        schema_version: 2,
        speech: { selection: SPEECH_SELECTION },
        text_selection: TEXT_SELECTION,
      });
    }
  });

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
    const input = createStandardInput(
      currentStandardDraft("Definition fixture."),
      { defaultTemplate: template },
    );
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
    const input = createStandardInput(
      currentStandardDraft("Provider trace fixture."),
      { defaultTemplate: template },
    );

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

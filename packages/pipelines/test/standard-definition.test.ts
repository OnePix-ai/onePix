import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  createStandardInput,
  buildProductionPlan,
  canonicalCreationValue,
  productionPhaseDraftSchema,
  productionPhasePolicySchema,
  productionPhaseResultSchema,
  productionPhaseTargets,
  type ProductionPhaseDraft,
  type ProductionPhasePort,
} from "@onepix/application";
import {
  artifactRefSchema,
  videoCreationDocumentSchema,
  resourceRefSchema,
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

import { pipelineProductionDraft } from "../src/production-phase.js";
import { standardContextSchema } from "../src/standard/contracts.js";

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
function currentStandardDraft(text: string) {
  return {
    authoring: { schema_version: 1 as const, narration: true, visual_kind: "graphic" as const, output: { schema_version: 1 as const, width: 1080, height: 1920, fps: { numerator: 30, denominator: 1 }, duration_frames: 30, duration_tolerance_frames: 0 } },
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
        channels: 2,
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

// This port models only the logical unit phase. Its placeholders and digests do
// not claim a produced proxy, native receipt, or live owner authorization.
const UNIT_PHASE_ID = "standard_definition_unit_phase";
const phaseDigest = (value: unknown) => createHash("sha256")
  .update(canonicalCreationValue(value)).digest("hex");

function canonicalPhaseContext(raw: unknown) {
  const context = standardContextSchema.parse(raw);
  const {
    production_preparation: _preparation,
    production_plan: _plan,
    production_source_context: _source,
    ...original
  } = context;
  return productionPhaseDraftSchema.parse(pipelineProductionDraft(
    "standard", standardContextSchema.parse(original),
  ));
}

function unitPhaseDraft(canonical: ProductionPhaseDraft) {
  let start = 0;
  const artifacts = canonical.shots.map((shot, index) => {
    const digest = phaseDigest({ kind: "unit-storyboard-placeholder", task_id: canonical.task_id, shot_id: shot.id });
    return {
      id: `placeholder_${index}`, revision: 0, kind: "image", digest,
      dependencies: [],
      content: artifactRefSchema.parse({ schema_version: 1, task_id: canonical.task_id,
        id: `art_${String(index).padStart(26, "0")}`, kind: "image", digest }),
      placeholder: { schema_version: 1, kind: "storyboard", phase_id: UNIT_PHASE_ID },
    };
  });
  return videoCreationDocumentSchema.parse({
    schema_version: 2, work_kind: "video", id: `work_${canonical.task_id}`, revision: 0,
    brief: { title: canonical.title, objective: canonical.objective,
      language: "zh-CN", output: canonical.output },
    artifacts,
    shots: canonical.shots.map((shot, index) => {
      const visual = { id: artifacts[index]!.id, revision: 0 };
      return { id: shot.id, intent: shot.text, caption: shot.text,
        ...(shot.narration ? { narration: shot.narration } : {}),
        duration_frames: shot.duration_frames, candidates: [visual], selected_visual: visual,
        visual_motion: shot.visual_motion ?? { kind: "still" },
        locked: { visual: false, duration: false, caption: false } };
    }),
    timeline: { clips: canonical.shots.map((shot, index) => {
      const start_frame = start; start += shot.duration_frames;
      return { id: `clip_${index}`, shot_id: shot.id,
        artifact: { id: artifacts[index]!.id, revision: 0 }, start_frame,
        duration_frames: shot.duration_frames, source_in_frame: shot.source_in_frame ?? 0 };
    }) },
    audio_tracks: [], resource_bindings: [],
  });
}

function storedUnitPhase(raw: unknown) {
  const context = standardContextSchema.parse(raw);
  const canonical = canonicalPhaseContext(context);
  const prepared = productionPhaseResultSchema.parse(context.production_preparation);
  if (prepared.phase_id !== UNIT_PHASE_ID || prepared.status !== "unavailable" ||
      prepared.request_digest !== phaseDigest(canonical) ||
      prepared.draft_ref.task_id !== canonical.task_id ||
      prepared.assessment_ref.task_id !== canonical.task_id ||
      phaseDigest(prepared.draft) !== phaseDigest(unitPhaseDraft(canonical))) {
    throw Error("unit_production_original_preparation_mismatch");
  }
  return { context, canonical, prepared };
}

function unitProductionPhase(): ProductionPhasePort {
  return {
    async prepare(raw, signal) {
      signal.throwIfAborted();
      const canonical = productionPhaseDraftSchema.parse(raw);
      if (canonical.pipeline_id !== "standard" || canonical.shots.some(shot => shot.source) ||
          phaseDigest(canonical) !== phaseDigest(canonicalPhaseContext(canonical.context))) {
        throw Error("unit_production_canonical_context_mismatch");
      }
      const draft = unitPhaseDraft(canonical);
      const ref = (id: string, digest: string) => resourceRefSchema.parse({
        schema_version: 1, task_id: canonical.task_id, id, digest,
      });
      const prepared = productionPhaseResultSchema.parse({
        schema_version: 1, phase_id: UNIT_PHASE_ID, request_digest: phaseDigest(canonical),
        status: "unavailable", reason: "Controlled unit phase has no native proxy effects",
        draft, draft_ref: ref(`res_${"d".repeat(26)}`, phaseDigest(draft)),
        assessment_ref: ref(`res_${"a".repeat(26)}`, phaseDigest({ status: "unavailable" })),
        ...(canonical.narration_requested ? { missing_audio: "Unit preparation precedes speech synthesis" } : {}),
      });
      signal.throwIfAborted();
      return prepared;
    },
    async reconcile(checkpoint, signal) {
      signal.throwIfAborted();
      if (checkpoint.completed_stage !== "prepare_production" || checkpoint.next_stage !== "produce_assets") {
        throw Error("unit_production_committed_barrier_required");
      }
      storedUnitPhase(checkpoint.context);
      signal.throwIfAborted();
      return undefined;
    },
    async resolveProduction(input, signal) {
      signal.throwIfAborted();
      const { context, canonical, prepared } = storedUnitPhase(input.context);
      if (input.pipeline_id !== "standard" || input.task_id !== canonical.task_id) {
        throw Error("unit_production_task_identity_mismatch");
      }
      const policy = productionPhasePolicySchema.parse(context.input.production_phase);
      const plan = buildProductionPlan({
        phase_id: prepared.phase_id, request_digest: prepared.request_digest,
        checkpoint_digest: phaseDigest(context), canonical,
        prepared: prepared.draft, current: prepared.draft, policy,
        target_seal: { schema_version: 1, selector: policy.automatic_repair.target_selector,
          request_digest: prepared.request_digest, policy_digest: phaseDigest(policy),
          draft_digest: phaseDigest(prepared.draft), targets: productionPhaseTargets(prepared.draft) },
        parent_allowance_digest: phaseDigest({ kind: "controlled-unit-allowance", host_authority: false }),
        feedback_event_ids: [],
      }, phaseDigest);
      signal.throwIfAborted();
      return plan;
    },
  };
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
    productionPhase: unitProductionPhase(),
    assets: {
      publishStatic: async () => { throw Error("Obsolete template render"); },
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
      async publishGraphic() {
        calls.push("assets.publishGraphic");
        const composed = artifact("co", "image");
        return {
          artifact: composed,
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
    composition: {
      verifyPublication: async () => { calls.push("composition.verifyPublication"); },
      compose: async request => {
        calls.push("composition.compose"); const output = request.document.brief.output;
        return { artifact: artifact("fn", "video"), path: `media/${artifact("fn", "video").id}.mp4`, size: 1200, probe: videoProbe(output.duration_frames * output.fps.denominator / output.fps.numerator), owner_id: "fixture_run_owner", receipt_ref: resourceRefSchema.parse({ schema_version: 1, id: `res_${"r".repeat(26)}`, task_id: TASK_ID, digest: "a".repeat(64) }), work_ref: resourceRefSchema.parse({ schema_version: 1, id: `res_${"w".repeat(26)}`, task_id: TASK_ID, digest: "b".repeat(64) }) };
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
  it("resumes the original authored source checkpoint without rewriting request or model pins", async () => {
    const source = definitionHarness(), definition = createStandardDefinition({ provider_snapshot: PROVIDER_TRACE });
    await source.runner.run({ definition, input: source.input, services: source.services, signal: new AbortController().signal, taskId: TASK_ID });
    const original = source.checkpoints.find(checkpoint => checkpoint.completed_stage === "produce_assets")!;
    const before = structuredClone(original), resumed = definitionHarness();
    resumed.setResumeCheckpoint(original);
    await resumed.runner.resume({ definition, services: resumed.services, signal: new AbortController().signal, taskId: TASK_ID });
    expect(original).toEqual(before);
    expect(resumed.calls).not.toContain("assets.synthesizeSpeech");
    expect(resumed.calls).not.toContain("assets.publishGraphic");
    expect(resumed.calls).not.toContain("capabilities.resolve");
    for (const saved of resumed.checkpoints) {
      expect(saved.context.input).toEqual(source.input);
      expect(saved.context.provider_snapshot).toEqual(PROVIDER_TRACE);
      expect(saved.original_request).toEqual(original.original_request);
      expect(saved.request_sha256).toEqual(original.request_sha256);
    }
    expect(resumed.checkpoints.length).toBeGreaterThan(0);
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
    if (result.status !== "completed") throw Error("Expected completed pipeline");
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
      "assets.publishGraphic",
      "composition.compose",
      "composition.verifyPublication",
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

it("runs the actual standard final step through original-owner composition with independent original media and sound", async () => {
  const h = definitionHarness(), requests: import("../src/full-pipeline-composition.js").FullPipelineCompositionRequest[] = [];
  const services = { ...h.services, media: { ...h.services.media,
    concat: async () => { throw Error("Obsolete concat route"); }, mixBgm: async () => { throw Error("Obsolete BGM route"); },
  }, composition: { ...h.services.composition!, compose: async (request: import("../src/full-pipeline-composition.js").FullPipelineCompositionRequest) => {
    requests.push(request);
    return { artifact: artifact("fn", "video"), path: `media/${artifact("fn", "video").id}.mp4`, size: 1200, probe: videoProbe(1), owner_id: "real_run_owner", receipt_ref: resourceRefSchema.parse({ schema_version: 1, id: `res_${"r".repeat(26)}`, task_id: TASK_ID, digest: "a".repeat(64) }), work_ref: resourceRefSchema.parse({ schema_version: 1, id: `res_${"w".repeat(26)}`, task_id: TASK_ID, digest: "b".repeat(64) }) } as const;
  } } };
  const result = await h.runner.run({ taskId: TASK_ID, definition: createStandardDefinition(), input: h.input, services, signal: new AbortController().signal });
  expect(result.completed_stages).toEqual(pipelineStages);
  expect(requests).toHaveLength(1);
  const work = requests[0]!.document;
  expect(work.brief.title).toBe("Definition");
  expect(work.timeline.clips[0]?.artifact.id).toBe(work.shots[0]?.selected_visual?.id);
  expect(work.audio_tracks).toEqual([expect.objectContaining({ role: "narration", locked: true, clips: [expect.objectContaining({ source_in_frame: 0, gain: 1 })] })]);
  expect(work.artifacts.every(source => source.kind === "text" || source.content.id !== artifact("sg", "video").id)).toBe(true);
  expect(h.calls).not.toContain("media.concat"); expect(h.calls).not.toContain("media.mixBgm");
});

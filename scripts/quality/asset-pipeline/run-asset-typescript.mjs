import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  artifactRefSchema,
  resourceRefSchema,
  templateBundleRefSchema,
} from "../../../packages/domain/src/media-ref.ts";
import {
  assetBasedContextSchema,
  createAssetBasedDefinition,
} from "../../../packages/pipelines/src/asset-based/index.ts";
import { createAssetBasedInput } from
  "../../../packages/application/src/asset-based/defaults.ts";
import { PipelineRunner } from "../../../packages/pipelines/src/runner.ts";
import { creationDocumentSchema } from "../../../packages/domain/src/creation.ts";
import { canonicalCreationValue } from "../../../packages/application/src/creation/contracts.ts";
import { buildProductionPlan } from "../../../packages/application/src/creation/production-plan.ts";
import { productionPhaseDraftSchema, productionPhaseResultSchema, productionPhaseTargets } from "../../../packages/application/src/creation/production-phase.ts";
import { productionPhasePolicySchema } from "../../../packages/application/src/creation/production-phase-policy.ts";
import { pipelineProductionDraft } from "../../../packages/pipelines/src/production-phase.ts";

const stageOrder = Object.freeze([
  "setup_environment",
  "determine_title",
  "generate_content",
  "plan_visuals",
  "initialize_storyboard",
  "prepare_production",
  "produce_assets",
  "post_production",
  "finalize",
]);

const securityModel = Object.freeze({
  audio_concat: "structured_media_job",
  missing_resource: "fail_closed_imported_resource",
  provider_selection: "snapshot_pinned_registry_selection",
  scene_asset_reference: "opaque_resource_id",
  tail_frame_reference: "owned_artifact",
});
const fixtureProfileId = "provider_profile_00000000000000000000000000";
const fixtureAnalysisSelection = Object.freeze({
  model_id: "fixture",
  profile_id: fixtureProfileId,
  provider_id: "deterministic",
});
const fixtureTextSelection = fixtureAnalysisSelection;
const fixtureSpeechSelection = fixtureAnalysisSelection;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function artifact(id, kind, taskId) {
  return artifactRefSchema.parse({
    digest: sha256(`${id}:${kind}`),
    id,
    kind,
    schema_version: 1,
    task_id: taskId,
  });
}

function intendedArtifact(output, taskId) {
  if (output.task_id !== taskId) throw new Error("Characterization artifact owner mismatch");
  return artifact(output.id, output.kind, taskId);
}

function audioProbe(duration) {
  return {
    format: { duration, format_name: "mp3" },
    streams: [{
      channels: 1,
      codec_name: "mp3",
      codec_type: "audio",
      sample_rate: 48_000,
    }],
  };
}

function videoProbe(duration) {
  return {
    format: { duration, format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
    streams: [
      {
        channels: 2,
        codec_name: "aac",
        codec_type: "audio",
        sample_rate: 48_000,
      },
      {
        codec_name: "h264",
        codec_type: "video",
        height: 1920,
        pixel_format: "yuv420p",
        r_frame_rate: "30/1",
        width: 1080,
      },
    ],
  };
}

function requireFixture(value) {
  if (
    value?.schema_version !== 1 ||
    value?.scenario_id !== "asset.mixed" ||
    typeof value?.task_id !== "string" ||
    !Array.isArray(value?.assets) ||
    value.assets.length !== 2 ||
    !Array.isArray(value?.script) ||
    value.script.length !== 3
  ) throw new Error("Asset pipeline AssetBased input fixture is invalid");
  return value;
}

function normalizeInput(fixture) {
  return {
    assets: fixture.assets.map(({ asset_id, display_name, kind }) => ({
      asset_id,
      display_name,
      kind,
    })),
    intent: fixture.intent,
    target_duration_seconds: fixture.target_duration_seconds,
    title: fixture.title,
  };
}

function resolutionFor(reference, fixture) {
  const exact = fixture.assets.find(({ resource }) => resource.id === reference);
  if (exact !== undefined) return { asset_id: exact.asset_id, resolution: "exact" };
  const named = fixture.assets.find(({ display_name }) => display_name === reference);
  if (named !== undefined) return { asset_id: named.asset_id, resolution: "display_name" };
  return { asset_id: fixture.assets[0].asset_id, resolution: "fallback" };
}

function normalizeOutput(context, output, fixture) {
  const assetIds = new Map(fixture.assets.map(({ asset_id, resource }) => [
    resource.id,
    asset_id,
  ]));
  return {
    analyzed_assets: context.analyzed_assets.map(({ description, kind, resource }) => ({
      asset_id: assetIds.get(resource.id),
      description,
      kind,
    })),
    duration_seconds: output.duration_seconds,
    frame_count: output.frame_count,
    pipeline: `${output.pipeline.id}@${output.pipeline.version}`,
    resolved_assets: context.scenes.map(({ asset }) => assetIds.get(asset.resource.id)),
    storyboard: {
      canvas: {
        height: context.storyboard.config.media_height,
        width: context.storyboard.config.media_width,
      },
      frames: context.storyboard.frames.map((frame, index) => ({
        asset_id: assetIds.get(context.scenes[index].asset.resource.id),
        duration_seconds: frame.duration,
        index: frame.index,
        media_type: frame.media_type,
        narration: frame.narration,
      })),
      composition: "authored-work",
      total_duration_seconds: context.storyboard.total_duration,
    },
    title: context.title,
    warnings: output.warnings.map(({ target }) => target),
  };
}

function normalizeTrace(events, calls, context, fixture) {
  const stages = events
    .filter(({ type }) => type === "stage.started")
    .map(({ stage }) => stage);
  if (JSON.stringify(stages) !== JSON.stringify(stageOrder)) {
    throw new Error("Asset pipeline TypeScript stage trace is incomplete");
  }
  const byStage = new Map(stageOrder.map((stage) => [stage, []]));
  for (const call of calls) byStage.get(call.stage).push(call.operation);
  byStage.get("plan_visuals").push(...fixture.script.map((scene) => ({
    name: "scene.match",
    scene_number: scene.scene_number,
    ...resolutionFor(scene.asset_reference, fixture),
  })));
  byStage.get("initialize_storyboard").push({
    frame_count: context.storyboard.frames.length,
    height: context.storyboard.config.media_height,
    name: "storyboard.initialize",
    width: context.storyboard.config.media_width,
  });
  return stageOrder.map((stage) => ({
    operations: byStage.get(stage),
    stage,
  }));
}

// Controlled offline host only: no rendered proxy, physical source proof or spend authority.
// The real runner, canonical phase service and production-plan builder remain in the path.
const phaseDigest = value => sha256(canonicalCreationValue(value));
function createCharacterizationPhase(taskId, input, record, currentCheckpoint) {
  const phaseId = "offline_asset_characterization";
  const request = { schema_version: 1, pipeline_id: "asset-based", pipeline_version: "1.0.0", input };
  const requestDigest = phaseDigest(request);
  let preparation;
  const canonical = raw => {
    const { production_preparation: _prepared, production_plan: _plan, production_source_context: _source, ...context } = assetBasedContextSchema.parse(raw);
    return productionPhaseDraftSchema.parse(pipelineProductionDraft("asset-based", context));
  };
  const validateCheckpoint = (checkpoint, completed, next) => {
    if (!checkpoint || checkpoint.task_id !== taskId || checkpoint.pipeline_id !== "asset-based" ||
        checkpoint.completed_stage !== completed || checkpoint.next_stage !== next ||
        checkpoint.request_sha256 !== requestDigest || phaseDigest(checkpoint.original_request) !== requestDigest) {
      throw Error("Characterization original production checkpoint mismatch");
    }
    return checkpoint;
  };
  const storedPreparation = checkpoint => {
    validateCheckpoint(checkpoint, "prepare_production", "produce_assets");
    const saved = productionPhaseResultSchema.parse(checkpoint.context.production_preparation);
    if (!preparation || phaseDigest(saved) !== phaseDigest(preparation) || saved.request_digest !== requestDigest) {
      throw Error("Characterization original production preparation mismatch");
    }
    return saved;
  };
  return {
    async prepare(raw, signal) {
      signal.throwIfAborted();
      const original = productionPhaseDraftSchema.parse(raw);
      const checkpoint = validateCheckpoint(currentCheckpoint(), "initialize_storyboard", "prepare_production");
      if (original.task_id !== taskId || original.pipeline_id !== "asset-based" ||
          phaseDigest(original) !== phaseDigest(canonical(checkpoint.context))) {
        throw Error("Characterization canonical production draft mismatch");
      }
      const artifacts = original.shots.map((shot, index) => {
        const source = shot.source?.kind === "task-resource" && input.assets.find(asset =>
          phaseDigest(asset.resource) === phaseDigest(shot.source.ref));
        if (!source) throw Error("Characterization phase requires the exact selected fixture resource");
        const digest = phaseDigest({ kind: "offline-placeholder", shot_id: shot.id, source: shot.source });
        return { id: `placeholder_${index}`, revision: 0, kind: source.kind, digest, dependencies: [],
          content: artifactRefSchema.parse({ schema_version: 1, task_id: taskId,
            id: `art_${String(index).padStart(26, "0")}`, kind: source.kind, digest }),
          placeholder: { schema_version: 1, kind: "storyboard", phase_id: phaseId } };
      });
      let start = 0;
      const draft = creationDocumentSchema.parse({
        schema_version: 2, work_kind: "video", id: `work_${taskId}`, revision: 0,
        brief: { title: original.title, objective: original.objective, language: "zh-CN", output: original.output },
        artifacts,
        shots: original.shots.map((shot, index) => {
          const visual = { id: artifacts[index].id, revision: 0 };
          return { id: shot.id, intent: shot.text, duration_frames: shot.duration_frames,
            ...(shot.narration ? { narration: shot.narration } : {}),
            ...(shot.visual_motion ? { visual_motion: shot.visual_motion } : {}),
            candidates: [visual], selected_visual: visual, locked: { visual: false, duration: false, caption: false } };
        }),
        timeline: { clips: original.shots.map((shot, index) => {
          const start_frame = start; start += shot.duration_frames;
          return { id: `clip_${index}`, shot_id: shot.id, artifact: { id: artifacts[index].id, revision: 0 },
            start_frame, duration_frames: shot.duration_frames, source_in_frame: shot.source_in_frame ?? 0 };
        }) },
        audio_tracks: [], resource_bindings: [],
      });
      const ref = (id, value) => resourceRefSchema.parse({ schema_version: 1, task_id: taskId, id, digest: phaseDigest(value) });
      preparation = productionPhaseResultSchema.parse({
        schema_version: 1, phase_id: phaseId, request_digest: requestDigest, status: "unavailable",
        reason: "Offline characterization does not render a storyboard proxy", draft,
        draft_ref: ref(`res_${"d".repeat(26)}`, draft),
        assessment_ref: ref(`res_${"a".repeat(26)}`, { status: "unavailable" }),
        ...(original.narration_requested ? { missing_audio: "Offline preparation precedes production speech synthesis" } : {}),
      });
      record("prepare_production", { name: "production.prepare", status: preparation.status, shot_count: draft.shots.length });
      return preparation;
    },
    async reconcile(checkpoint, signal) {
      signal.throwIfAborted();
      storedPreparation(checkpoint);
      record("prepare_production", { name: "production.reconcile", status: "unavailable" });
      return undefined;
    },
    async resolveProduction(value, signal) {
      signal.throwIfAborted();
      const checkpoint = currentCheckpoint(), prepared = storedPreparation(checkpoint);
      if (value.task_id !== taskId || value.pipeline_id !== "asset-based" ||
          phaseDigest(value.context) !== phaseDigest(checkpoint.context)) {
        throw Error("Characterization production context mismatch");
      }
      const policy = productionPhasePolicySchema.parse(input.production_phase);
      const plan = buildProductionPlan({
        phase_id: phaseId, request_digest: requestDigest, checkpoint_digest: phaseDigest(checkpoint),
        canonical: canonical(checkpoint.context), prepared: prepared.draft, current: prepared.draft, policy,
        target_seal: { schema_version: 1, selector: policy.automatic_repair.target_selector,
          request_digest: requestDigest, policy_digest: phaseDigest(policy), draft_digest: phaseDigest(prepared.draft),
          targets: productionPhaseTargets(prepared.draft) },
        parent_allowance_digest: phaseDigest({ kind: "offline-characterization", host_authority: false, task_id: taskId }),
        feedback_event_ids: [],
      }, phaseDigest);
      record("produce_assets", { name: "production.resolve", shot_count: plan.effective.shots.length });
      return plan;
    },
  };
}

function createHarness(fixture) {
  const calls = [];
  const events = [];
  const checkpoints = [];
  const taskId = fixture.task_id;
  const template = templateBundleRefSchema.parse({
    digest: "a".repeat(64),
    id: "onepix.1080x1920.asset-default",
    version: "1.0.0",
  });
  const resources = fixture.assets.map(({ display_name, kind, resource }) => ({
    display_name,
    kind,
    resource: resourceRefSchema.parse(resource),
  }));
  const input = createAssetBasedInput({
    authoring: { schema_version: 1, narration: true, visual_kind: "image", output: { schema_version: 1, width: 1080, height: 1920, fps: { numerator: 30, denominator: 1 }, duration_frames: fixture.script.reduce((sum, scene) => sum + scene.duration_seconds * 30, 0), duration_tolerance_frames: 0 }, shots: fixture.script.map((scene, index) => ({ id: `shot_${index}`, visual_kind: fixture.assets.find(asset => asset.resource.id === scene.asset_reference || asset.display_name === scene.asset_reference)?.kind ?? "image", duration_frames: scene.duration_seconds * 30 })) },
    analysis_selection: fixtureAnalysisSelection,
    animation: { mode: "none" },
    assets: resources,
    bgm: { mode: "none" },
    intent: fixture.intent,
    schema_version: 2,
    speech: {
      mode: "direct",
      selection: fixtureSpeechSelection,
      speed: 1.2,
      voice_id: "zh-CN-YunjianNeural",
    },
    target_duration_seconds: fixture.target_duration_seconds,
    text_selection: fixtureTextSelection,
    title: fixture.title,
    video_fps: 30,
  }, {
    defaultTemplate: template,
  });
  let speechIndex = 0;
  const probes = new Map();
  const record = (stage, operation) => calls.push({ operation, stage });
  const publish = (output, probe, size = 100) => {
    const published = {
      artifact: intendedArtifact(output, taskId),
      path: `${output.kind === "audio" ? "speech" : "media"}/${output.id}.${
        output.kind === "audio" ? "mp3" : output.kind === "image" ? "png" : "mp4"
      }`,
      ...(probe === null ? {} : { probe }),
      size,
    };
    if (probe !== null) probes.set(published.artifact.id, probe);
    return published;
  };
  let materializedIndex = 0;
  const services = {
    productionPhase: createCharacterizationPhase(taskId, input, record, () => checkpoints.at(-1)),
    composition: {
      async materialize(request) {
        if (request.source.kind !== "task-resource") throw Error("Fixture requires an original resource");
        const source = fixture.assets.find(({ resource }) => resource.id === request.source.ref.id);
        if (!source || request.task_id !== taskId) throw Error("Fixture source owner mismatch");
        const frame_index = materializedIndex++;
        record("produce_assets", { name: "visual.materialize", asset_id: source.asset_id, frame_index, kind: request.kind });
        const output = { schema_version: 1, task_id: taskId, kind: request.kind, id: `art_${frame_index.toString(36).padStart(24, "0")}ma` };
        return { ...publish(output, request.kind === "video" ? videoProbe(15) : null, 200), probe: request.kind === "video" ? videoProbe(15) : null, source_receipt: request.source.ref };
      },
      async compose(request) {
        const output = request.document.brief.output, duration = output.duration_frames * output.fps.denominator / output.fps.numerator;
        record("post_production", { name: "composition.publish", duration_seconds: duration });
        return { ...publish({ schema_version: 1, task_id: taskId, kind: "video", id: `art_${"0".repeat(24)}fn` }, videoProbe(duration), 1200), owner_id: "fixture_original_run", receipt_ref: resourceRefSchema.parse({ schema_version: 1, task_id: taskId, id: `res_${"r".repeat(26)}`, digest: "a".repeat(64) }), work_ref: resourceRefSchema.parse({ schema_version: 1, task_id: taskId, id: `res_${"w".repeat(26)}`, digest: "b".repeat(64) }) };
      },
      async verifyPublication() { record("finalize", { name: "composition.verify" }); },
    },
    analysis: {
      async analyze(request) {
        const resourceId = request.inputs[0].resource.id;
        const source = fixture.assets.find(({ resource }) => resource.id === resourceId);
        if (source.kind === "video") {
          record("setup_environment", {
            asset_id: source.asset_id,
            description: fixture.descriptions[source.asset_id],
            name: "analysis.video.fallback",
          });
          throw new Error("fixture video analysis failure");
        }
        record("setup_environment", {
          asset_id: source.asset_id,
          description: fixture.descriptions[source.asset_id],
          name: "analysis.image",
        });
        return {
          adapter: { id: "fixture", version: "1.0.0" },
          diagnostics: [],
          response: fixture.descriptions[source.asset_id],
          response_format: "text",
        };
      },
    },
    assets: {
      async animate() {
        throw new Error("Offline fixture must not animate assets");
      },
      async composeScene() { throw Error("Obsolete composeScene route"); },
      async extractTailFrame() {
        throw new Error("Offline fixture must not extract an animation tail");
      },
      async materializeVisual() { throw Error("Obsolete materializeVisual route"); },
      async synthesizeSpeech(request) {
        const id = `art_${speechIndex.toString(36).padStart(24, "0")}sp`;
        speechIndex += 1;
        const probe = audioProbe(1);
        record("produce_assets", {
          duration_seconds: 1,
          name: "speech.synthesize",
          text: request.text,
        });
        const published = {
          artifact: artifact(id, "audio", taskId),
          path: `speech/${id}.mp3`,
          probe,
          size: 50,
        };
        probes.set(id, probe);
        return published;
      },
    },
    clock: { now: () => new Date(fixture.now) },
    content: {
      async script() {
        record("generate_content", {
          name: "content.script",
          scene_count: fixture.script.length,
        });
        return {
          scenes: fixture.script.map((scene) => ({
            asset_path: scene.asset_reference,
            duration: scene.duration_seconds,
            narrations: scene.narrations,
            scene_number: scene.scene_number,
          })),
        };
      },
    },
    media: {
      async concat() { throw Error("Obsolete concat route"); },
      async concatAudio(job) {
        const probe = audioProbe(job.duration_ms / 1_000);
        record("produce_assets", {
          duration_seconds: probe.format.duration,
          input_count: job.inputs.length,
          name: "audio.concat",
        });
        return publish(job.output, probe, 100);
      },
      async mixBgm() { throw Error("Obsolete mixBgm route"); },
      async probe(media) {
        const probe = probes.get(media.id);
        if (probe === undefined) throw new Error("Missing fixture probe");
        return probe;
      },
    },
    persistence: {
      async saveMetadata() {
        record("finalize", { name: "persistence.metadata", outcome: "saved" });
      },
      async saveStoryboard() {
        record("finalize", { name: "persistence.storyboard", outcome: "warning" });
        throw new Error("fixture storyboard persistence failure");
      },
    },
    templates: {
      async describe() {
        return {
          bundle: template,
          canvas: { height: 1920, width: 1080 },
          compatible_resource_fields: [],
          default_parameters: { brand: "onePix" },
          frame_template: "onepix.1080x1920.asset-default",
        };
      },
    },
    workspace: {
      async prepare() {
        record("setup_environment", { name: "workspace.prepare" });
      },
    },
  };
  const runner = new PipelineRunner({
    checkpointStore: {
      load: async () => checkpoints.at(-1),
      remove: async () => undefined,
      save: async (checkpoint) => checkpoints.push(checkpoint),
    },
    clock: services.clock,
    pipelineEventSink: { emit: async (event) => events.push(event) },
    requestHasher: { hash: async request => phaseDigest(request) },
    sleeper: { sleep: async () => undefined },
    traceSink: { emit: async () => undefined },
  });
  return { calls, checkpoints, events, input, runner, services };
}

export async function runAssetTypescriptCharacterization(value) {
  const fixture = requireFixture(value);
  const harness = createHarness(fixture);
  const result = await harness.runner.run({
    definition: createAssetBasedDefinition(),
    input: harness.input,
    services: harness.services,
    signal: new AbortController().signal,
    taskId: fixture.task_id,
  });
  const context = assetBasedContextSchema.parse(harness.checkpoints.at(-1).context);
  return {
    implementation: "typescript",
    input: normalizeInput(fixture),
    output: normalizeOutput(context, result.output, fixture),
    safety: { network_calls: 0, paid_provider_calls: 0 },
    scenario_id: fixture.scenario_id,
    schema_version: 1,
    security_model: securityModel,
    trace: normalizeTrace(harness.events, harness.calls, context, fixture),
  };
}

async function main(args) {
  const inputFlag = args.indexOf("--input");
  const outputFlag = args.indexOf("--output");
  if (
    args.length !== 4 ||
    inputFlag < 0 ||
    outputFlag < 0 ||
    inputFlag === outputFlag
  ) throw new Error("Usage: run-asset-typescript.mjs --input <path> --output <path>");
  const inputPath = resolve(args[inputFlag + 1]);
  const outputPath = resolve(args[outputFlag + 1]);
  const result = await runAssetTypescriptCharacterization(
    JSON.parse(await readFile(inputPath, "utf8")),
  );
  await mkdir(dirname(outputPath), { recursive: true });
  const temporaryPath = `${outputPath}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  await rename(temporaryPath, outputPath);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

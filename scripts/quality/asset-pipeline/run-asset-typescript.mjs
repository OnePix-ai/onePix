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

const stageOrder = Object.freeze([
  "setup_environment",
  "determine_title",
  "generate_content",
  "plan_visuals",
  "initialize_storyboard",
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
      load: async () => null,
      remove: async () => undefined,
      save: async (checkpoint) => checkpoints.push(checkpoint),
    },
    clock: services.clock,
    pipelineEventSink: { emit: async (event) => events.push(event) },
    requestHasher: { hash: async () => "f".repeat(64) },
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

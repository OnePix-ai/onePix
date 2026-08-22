import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createDigitalHumanInput } from
  "../../../packages/application/src/digital-human/defaults.ts";
import {
  artifactRefSchema,
  resourceRefSchema,
} from "../../../packages/domain/src/media-ref.ts";
import { digitalHumanOutputSchema } from
  "../../../packages/pipelines/src/digital-human/contracts.ts";
import { createDigitalHumanDefinition } from
  "../../../packages/pipelines/src/digital-human/definition.ts";
import { PipelineRunner } from "../../../packages/pipelines/src/runner.ts";

import { createUtilityFixtureDigitalHumanServices } from
  "../../../apps/desktop/src/utility/digital-human/fixture-services.js";
import { StandardArtifactManifestRegistry } from
  "../../../apps/desktop/src/utility/standard/media-service.js";
import { canonicalDigitalHumanCharacterizationJson } from
  "./digital-human-characterization.mjs";

const stageOrder = Object.freeze([
  "setup_environment",
  "resolve_script",
  "compose_presenter",
  "synthesize_speech",
  "generate_talking_video",
  "finalize",
]);
const securityModel = Object.freeze({
  provider_paths: "unified_stage_order",
  publication: "verified_task_owned_artifacts",
  resource_identity: "opaque_task_resources",
  role_input: "single_resource_per_role",
  product_operations: "separate_text_and_image",
});
const fixtureTextSelection = Object.freeze({
  model_id: "fixture",
  profile_id: "provider_profile_00000000000000000000000000",
  provider_id: "deterministic",
});
const fixtureSpeechSelection = fixtureTextSelection;
const fixturePresenterSelection = Object.freeze({
  model_id: "wan2.7-image",
  profile_id: "provider_profile_00000000000000000000000001",
  provider_id: "dashscope",
});
const fixtureVideoSelection = Object.freeze({
  model_id: "wan2.7-r2v-2026-06-12",
  profile_id: "provider_profile_00000000000000000000000002",
  provider_id: "dashscope",
});

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function requireFixture(value) {
  if (
    value?.schema_version !== 1 ||
    !["digital-human.character", "digital-human.custom", "digital-human.product"]
      .includes(value?.scenario_id) ||
    !["custom", "product"].includes(value?.mode) ||
    typeof value?.task_id !== "string" ||
    value?.character?.task_id !== value.task_id ||
    typeof value?.script !== "string" ||
    typeof value?.product_name !== "string" ||
    typeof value?.user_direction !== "string"
  ) throw new Error("Digital Human pipeline Digital Human input fixture is invalid");
  if (
    (value.mode === "product") !== (value.product?.task_id === value.task_id) ||
    (value.scenario_id === "digital-human.product") !== (value.mode === "product")
  ) throw new Error("Digital Human pipeline Digital Human role fixture is invalid");
  return value;
}

function audioProbe() {
  return {
    format: { duration: 1, format_name: "wav" },
    streams: [{
      channels: 1,
      codec_name: "pcm_s16le",
      codec_type: "audio",
      sample_rate: 48_000,
    }],
  };
}

function videoProbe() {
  return {
    format: { duration: 1, format_name: "mp4" },
    streams: [{
      codec_name: "h264",
      codec_type: "video",
      height: 1_920,
      width: 1_080,
    }],
  };
}

function createHarness(fixture) {
  const audit = [];
  const calls = [];
  const events = [];
  const media = new Map();
  const records = [];
  const bytesByPath = new Map();
  const taskId = fixture.task_id;
  const record = (stage, operation) => calls.push({ operation, stage });
  const artifactStore = {
    async get(candidateTaskId, path) {
      return candidateTaskId === taskId ? bytesByPath.get(path) : undefined;
    },
    async list(candidateTaskId) {
      return records.filter((entry) => entry.task_id === candidateTaskId);
    },
    async put(request) {
      if (request.task_id !== taskId) throw new Error("Fixture artifact owner mismatch");
      const bytes = new Uint8Array(request.bytes);
      const entry = {
        created_at: "2026-08-03T00:00:00.000Z",
        kind: request.kind,
        path: request.path,
        schema_version: 1,
        sha256: sha256(bytes),
        size: bytes.byteLength,
        task_id: taskId,
      };
      records.push(entry);
      bytesByPath.set(request.path, bytes);
      return entry;
    },
  };
  const registerResource = (value, mediaType, bytes) => {
    const resource = resourceRefSchema.parse(value);
    media.set(resource.id, { bytes: new Uint8Array(bytes), mediaType });
    return resource;
  };
  const character = registerResource(fixture.character, "image/png", [1, 2, 3]);
  const product = fixture.mode === "product"
    ? registerResource(fixture.product, "image/png", [4, 5, 6])
    : undefined;
  const publishSource = async (kind, path, bytes, id) => {
    const entry = await artifactStore.put({ bytes, kind, path, task_id: taskId });
    const artifact = artifactRefSchema.parse({
      digest: entry.sha256,
      id,
      kind,
      schema_version: 1,
      task_id: taskId,
    });
    media.set(artifact.id, {
      bytes: new Uint8Array(bytes),
      mediaType: kind === "audio"
        ? "audio/wav"
        : kind === "image" ? "image/png" : "video/mp4",
    });
    return { artifact, path, size: entry.size };
  };
  const standard = {
    assets: {
      async cancelWorkflow() {
        throw new Error("Digital Human pipeline fixture does not submit workflows");
      },
      async collectWorkflow() {
        throw new Error("Digital Human pipeline fixture does not submit workflows");
      },
      async generateImage() {
        audit.push("image.generate");
        record("compose_presenter", "image.generate");
        return publishSource(
          "image",
          "fixture/presenter.png",
          new Uint8Array([7, 8, 9]),
          `art_${"0".repeat(24)}fi`,
        );
      },
      async generateVideo() {
        audit.push("video.generate");
        record("generate_talking_video", "video.generate");
        return {
          ...await publishSource(
            "video",
            "fixture/video.mp4",
            new Uint8Array([13, 14, 15]),
            `art_${"0".repeat(24)}fv`,
          ),
          probe: videoProbe(),
        };
      },
      async submitWorkflow() {
        throw new Error("Digital Human pipeline fixture does not submit workflows");
      },
      async synthesizeSpeech() {
        audit.push("speech.synthesize");
        record("synthesize_speech", "speech.synthesize");
        return {
          ...await publishSource(
            "audio",
            "fixture/narration.wav",
            new Uint8Array([10, 11, 12]),
            `art_${"0".repeat(24)}fa`,
          ),
          probe: audioProbe(),
        };
      },
    },
    capabilities: {
      async resolve() {
        throw new Error("Digital Human pipeline fixture uses direct deterministic operations");
      },
    },
    clock: { now: () => new Date("2026-08-03T00:00:00.000Z") },
    media: {
      async probe(reference) {
        return reference.kind === "audio" ? audioProbe() : videoProbe();
      },
    },
    persistence: {
      async saveMetadata() {
        record("finalize", "persistence.metadata");
      },
    },
    workspace: {
      async prepare() {
        record("setup_environment", "workspace.prepare");
      },
    },
  };
  const baseServices = createUtilityFixtureDigitalHumanServices({
    artifactManifest: new StandardArtifactManifestRegistry(),
    artifactStore,
    fixtureCapabilityAudit: (operation) => audit.push(operation),
    generationMedia: {
      async resolve(reference) {
        const resolution = media.get(reference.id);
        if (resolution === undefined) throw new Error("Digital Human pipeline fixture media is missing");
        return {
          bytes: new Uint8Array(resolution.bytes),
          displayName: reference.id,
          mediaType: resolution.mediaType,
          reference,
          size: resolution.bytes.byteLength,
        };
      },
    },
    ids: { nextCorrelationId: () => "correlation_01k00000000000000000000000" },
    media: standard.media,
    standard,
  });
  const services = Object.freeze({
    ...baseServices,
    assets: Object.freeze({
      ...baseServices.assets,
      async materializeCharacter(request, signal) {
        record("compose_presenter", "character.materialize");
        return baseServices.assets.materializeCharacter(request, signal);
      },
    }),
    content: Object.freeze({
      async productScript(request, signal) {
        record("resolve_script", "text.generate");
        return baseServices.content.productScript(request, signal);
      },
    }),
  });
  const input = createDigitalHumanInput(
    fixture.mode === "product"
      ? {
          character,
          mode: "product",
          presenter: { selection: fixturePresenterSelection },
          product,
          product_name: fixture.product_name,
          schema_version: 2,
          script: fixture.script,
          speech: { mode: "direct", selection: fixtureSpeechSelection },
          text_selection: fixtureTextSelection,
          user_direction: fixture.user_direction,
          video: { selection: fixtureVideoSelection },
        }
      : {
          character,
          mode: "custom",
          schema_version: 2,
          script: fixture.script,
          speech: { mode: "direct", selection: fixtureSpeechSelection },
          text_selection: fixtureTextSelection,
          user_direction: fixture.user_direction,
          video: { selection: fixtureVideoSelection },
        },
  );
  const runner = new PipelineRunner({
    checkpointStore: {
      load: async () => null,
      remove: async () => undefined,
      save: async () => undefined,
    },
    clock: standard.clock,
    pipelineEventSink: { emit: async (event) => events.push(event) },
    requestHasher: { hash: async () => "f".repeat(64) },
    sleeper: { sleep: async () => undefined },
    traceSink: { emit: async () => undefined },
  });
  return { audit, calls, events, input, runner, services };
}

function normalizedTrace(events, calls, fixture) {
  const stages = events
    .filter(({ type }) => type === "stage.started")
    .map(({ stage }) => stage);
  if (JSON.stringify(stages) !== JSON.stringify(stageOrder)) {
    throw new Error("Digital Human pipeline TypeScript stage trace is incomplete");
  }
  const operations = new Map(stageOrder.map((stage) => [stage, []]));
  for (const call of calls) operations.get(call.stage).push(call.operation);
  if (fixture.mode === "custom") {
    operations.get("resolve_script").push("script.supplied");
  }
  return stageOrder.map((stage) => ({ operations: operations.get(stage), stage }));
}

export async function runDigitalHumanTypescriptCharacterization(value) {
  const fixture = requireFixture(value);
  const harness = createHarness(fixture);
  const result = await harness.runner.run({
    definition: createDigitalHumanDefinition(),
    input: harness.input,
    services: harness.services,
    signal: new AbortController().signal,
    taskId: fixture.task_id,
  });
  const output = digitalHumanOutputSchema.parse(result.output);
  return {
    audit: {
      network_calls: 0,
      operations: harness.audit,
      paid_provider_calls: 0,
    },
    implementation: "typescript",
    input: {
      mode: output.mode,
      product_name: fixture.product_name,
      script: fixture.script,
    },
    output: {
      artifacts: {
        narration: output.narration.path,
        presenter: output.presenter.path,
        video: output.final_video.path,
      },
      mode: output.mode,
      pipeline: `${output.pipeline.id}@${output.pipeline.version}`,
      presenter_source: fixture.mode === "product" ? "composed" : "character",
      resolved_script: output.resolved_script,
      warnings: output.warnings.map(({ message }) => message),
    },
    scenario_id: fixture.scenario_id,
    schema_version: 1,
    security_model: securityModel,
    trace: normalizedTrace(harness.events, harness.calls, fixture),
  };
}

async function main(args) {
  const inputFlag = args.indexOf("--input");
  const outputFlag = args.indexOf("--output");
  const workRootFlag = args.indexOf("--work-root");
  if (
    args.length !== 6 ||
    inputFlag < 0 ||
    outputFlag < 0 ||
    workRootFlag < 0
  ) {
    throw new Error(
      "Usage: run-digital-human-typescript.mjs --input <path> --output <path> --work-root <path>",
    );
  }
  const inputPath = resolve(args[inputFlag + 1]);
  const outputPath = resolve(args[outputFlag + 1]);
  await mkdir(resolve(args[workRootFlag + 1]), { recursive: true });
  const result = await runDigitalHumanTypescriptCharacterization(
    JSON.parse(await readFile(inputPath, "utf8")),
  );
  await mkdir(dirname(outputPath), { recursive: true });
  const temporaryPath = `${outputPath}.tmp`;
  await writeFile(
    temporaryPath,
    canonicalDigitalHumanCharacterizationJson(result),
    "utf8",
  );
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

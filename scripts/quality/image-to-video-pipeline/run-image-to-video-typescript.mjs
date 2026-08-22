import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createImageToVideoInput } from
  "../../../packages/application/src/image-to-video/defaults.ts";
import { resourceRefSchema } from "../../../packages/domain/src/media-ref.ts";
import { normalizeProbe } from "../../../packages/media/src/planning/probe.ts";
import { imageToVideoOutputSchema } from
  "../../../packages/pipelines/src/image-to-video/contracts.ts";
import { createImageToVideoDefinition } from
  "../../../packages/pipelines/src/image-to-video/definition.ts";
import { PipelineRunner } from "../../../packages/pipelines/src/runner.ts";

import {
  createUtilityFixtureImageToVideoServices,
  fixtureImageToVideoCapability,
} from
  "../../../apps/desktop/src/utility/image-to-video/fixture-services.js";
import { StandardArtifactManifestRegistry } from
  "../../../apps/desktop/src/utility/standard/media-service.js";
import { canonicalImageToVideoCharacterizationJson } from
  "./image-to-video-characterization.mjs";

const stageOrder = Object.freeze([
  "setup_environment",
  "resolve_capability",
  "generate_video",
  "verify_and_publish",
  "finalize",
]);
const legacySelection = Object.freeze({
  model_id: fixtureImageToVideoCapability.selection.model_id,
  provider_id: fixtureImageToVideoCapability.selection.provider_id,
});
const securityModel = Object.freeze({
  capability_catalog: "verified_semantic_i2v_catalog",
  first_image_disclosure: "explicit_first_image_disclosure",
  publication: "verified_task_owned_artifacts",
  recovery: "registered_external_task_recovery",
  resource_identity: "opaque_task_resources",
});
const resourceBytes = Object.freeze([
  new Uint8Array([1, 2, 3]),
  new Uint8Array([4, 5, 6]),
]);

export function projectImageToVideoRuntimeSelection(value) {
  if (
    JSON.stringify(value) !==
      JSON.stringify(fixtureImageToVideoCapability.selection)
  ) {
    throw new Error("Image-to-Video pipeline runtime selection is invalid");
  }
  return Object.freeze({
    model_id: value.model_id,
    provider_id: value.provider_id,
  });
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function requireFixture(value) {
  if (
    value?.schema_version !== 1 ||
    value?.scenario_id !== "i2v.first-image-only" ||
    typeof value?.task_id !== "string" ||
    !Array.isArray(value?.images) ||
    value.images.length !== 2 ||
    typeof value?.prompt !== "string" ||
    value.prompt.trim().length === 0 ||
    JSON.stringify(value.selection) !== JSON.stringify(legacySelection)
  ) throw new Error("Image-to-Video pipeline Image-to-Video input fixture is invalid");
  const images = value.images.map((candidate, index) => {
    const resource = resourceRefSchema.parse(candidate);
    if (
      resource.task_id !== value.task_id ||
      resource.digest !== sha256(resourceBytes[index])
    ) throw new Error("Image-to-Video pipeline Image-to-Video resource fixture is invalid");
    return resource;
  });
  if (images[0].id === images[1].id) {
    throw new Error("Image-to-Video pipeline Image-to-Video resources must be distinct");
  }
  return Object.freeze({ ...value, images: Object.freeze(images) });
}

function videoProbe() {
  return normalizeProbe({
    format: { duration: "1", format_name: "mp4" },
    streams: [{
      codec_name: "h264",
      codec_type: "video",
      height: 720,
      index: 0,
      width: 1_280,
    }],
  });
}

function createHarness(fixture) {
  const artifactManifest = new StandardArtifactManifestRegistry();
  const audit = [];
  const calls = [];
  const events = [];
  const records = [];
  const bytesByPath = new Map();
  const resourceIdentity = new Map([
    [fixture.images[0].id, "resource:first"],
    [fixture.images[1].id, "resource:ignored"],
  ]);
  const resources = new Map(fixture.images.map((resource, index) => [
    resource.id,
    {
      bytes: resourceBytes[index],
      mediaType: "image/png",
      reference: resource,
    },
  ]));
  const record = (stage, operation) => calls.push({ operation, stage });
  const artifactStore = {
    async get(taskId, path) {
      return taskId === fixture.task_id ? bytesByPath.get(path) : undefined;
    },
    async list(taskId) {
      return records.filter((entry) => entry.task_id === taskId);
    },
    async put(request) {
      if (request.task_id !== fixture.task_id) {
        throw new Error("Image-to-Video pipeline fixture artifact owner mismatch");
      }
      const existing = records.find((entry) => entry.path === request.path);
      if (existing !== undefined) return existing;
      const bytes = new Uint8Array(request.bytes);
      const entry = {
        created_at: "2026-08-03T00:00:00.000Z",
        kind: request.kind,
        path: request.path,
        schema_version: 1,
        sha256: sha256(bytes),
        size: bytes.byteLength,
        task_id: fixture.task_id,
      };
      records.push(entry);
      bytesByPath.set(request.path, bytes);
      return entry;
    },
  };
  const generationMedia = {
    async resolve(reference) {
      if (!("kind" in reference)) {
        const resource = resources.get(reference.id);
        if (resource === undefined) throw new Error("Image-to-Video pipeline fixture resource is missing");
        return {
          bytes: new Uint8Array(resource.bytes),
          displayName: resourceIdentity.get(reference.id),
          mediaType: resource.mediaType,
          reference: resource.reference,
          size: resource.bytes.byteLength,
        };
      }
      const artifact = artifactManifest.resolve(reference);
      if (artifact === undefined) throw new Error("Image-to-Video pipeline fixture artifact is missing");
      const bytes = bytesByPath.get(artifact.path);
      if (bytes === undefined) throw new Error("Image-to-Video pipeline fixture artifact bytes are missing");
      return {
        bytes: new Uint8Array(bytes),
        displayName: artifact.path,
        mediaType: "video/mp4",
        reference,
        size: bytes.byteLength,
      };
    },
  };
  const standard = {
    assets: {},
    capabilities: {},
    clock: { now: () => new Date("2026-08-03T00:00:00.000Z") },
    media: { probe: async () => videoProbe() },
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
  const base = createUtilityFixtureImageToVideoServices({
    artifactManifest,
    artifactStore,
    fixtureCapabilityAudit: (entry) => audit.push(entry),
    fixtureVideoBytes: new Uint8Array([7, 8, 9, 10]),
    generationMedia,
    media: standard.media,
    standard,
  });
  const services = Object.freeze({
    ...base,
    capabilities: Object.freeze({
      async resolve(request, signal) {
        const resolved = await base.capabilities.resolve(request, signal);
        record("resolve_capability", "capability.resolve:first_frame_i2v");
        return resolved;
      },
    }),
    generation: Object.freeze({
      async generate(request, signal, runtime) {
        const generated = await base.generation.generate(request, signal, runtime);
        record(
          "generate_video",
          `video.generate:${resourceIdentity.get(request.first_frame.id)}`,
        );
        return generated;
      },
    }),
    media: Object.freeze({
      async assertImage(request, signal) {
        await base.media.assertImage(request, signal);
        record(
          "setup_environment",
          `image.validate:${resourceIdentity.get(request.resource.id)}`,
        );
      },
      async publishFinal(request, signal) {
        const published = await base.media.publishFinal(request, signal);
        record("verify_and_publish", "video.publish");
        return published;
      },
    }),
  });
  const input = createImageToVideoInput({
    images: fixture.images,
    parameters: {},
    prompt: fixture.prompt,
    schema_version: 2,
    selection: fixtureImageToVideoCapability.selection,
  });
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
  return { audit, calls, events, input, resourceIdentity, runner, services };
}

function normalizedTrace(events, calls) {
  const stages = events
    .filter(({ type }) => type === "stage.started")
    .map(({ stage }) => stage);
  if (JSON.stringify(stages) !== JSON.stringify(stageOrder)) {
    throw new Error("Image-to-Video pipeline TypeScript stage trace is incomplete");
  }
  const operations = new Map(stageOrder.map((stage) => [stage, []]));
  for (const call of calls) operations.get(call.stage).push(call.operation);
  return stageOrder.map((stage) => ({ operations: operations.get(stage), stage }));
}

export async function runImageToVideoTypescriptCharacterization(value) {
  const fixture = requireFixture(value);
  const harness = createHarness(fixture);
  const result = await harness.runner.run({
    definition: createImageToVideoDefinition(),
    input: harness.input,
    services: harness.services,
    signal: new AbortController().signal,
    taskId: fixture.task_id,
  });
  const output = imageToVideoOutputSchema.parse(result.output);
  const inputSelection = projectImageToVideoRuntimeSelection(harness.input.selection);
  const outputSelection = projectImageToVideoRuntimeSelection(output.selection);
  if (harness.audit.length !== 1) {
    throw new Error("Image-to-Video pipeline TypeScript capability audit is invalid");
  }
  const generation = harness.audit[0];
  const normalizedResourceIds = generation.resource_ids.map((id) => {
    const normalized = harness.resourceIdentity.get(id);
    if (normalized === undefined) throw new Error("Image-to-Video pipeline provider audit resource is unknown");
    return normalized;
  });
  return {
    audit: {
      network_calls: generation.network ? 1 : 0,
      paid_provider_calls: generation.paid ? 1 : 0,
      video_generate: {
        capability: "first_frame_i2v",
        operation: generation.operation,
        resource_ids: normalizedResourceIds,
        selection: outputSelection,
      },
    },
    implementation: "typescript",
    input: {
      image_count: harness.input.images.length,
      images: harness.input.images.map((resource) =>
        harness.resourceIdentity.get(resource.id)),
      prompt: harness.input.prompt,
      selection: inputSelection,
    },
    output: {
      first_image: harness.resourceIdentity.get(output.first_image.id),
      ignored_image_count: output.ignored_image_count,
      pipeline: `${output.pipeline.id}@${output.pipeline.version}`,
      prompt: output.prompt,
      selected_image_count: output.selected_image_count,
      selection: outputSelection,
      video: output.final_video.path,
      warnings: output.warnings.map(({ message }) => message),
    },
    scenario_id: fixture.scenario_id,
    schema_version: 1,
    security_model: securityModel,
    trace: normalizedTrace(harness.events, harness.calls),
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
      "Usage: run-image-to-video-typescript.mjs --input <path> --output <path> --work-root <path>",
    );
  }
  const inputPath = resolve(args[inputFlag + 1]);
  const outputPath = resolve(args[outputFlag + 1]);
  await mkdir(resolve(args[workRootFlag + 1]), { recursive: true });
  const result = await runImageToVideoTypescriptCharacterization(
    JSON.parse(await readFile(inputPath, "utf8")),
  );
  await mkdir(dirname(outputPath), { recursive: true });
  const temporaryPath = `${outputPath}.tmp`;
  await writeFile(
    temporaryPath,
    canonicalImageToVideoCharacterizationJson(result),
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

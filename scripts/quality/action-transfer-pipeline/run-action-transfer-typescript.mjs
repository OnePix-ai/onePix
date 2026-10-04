import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createActionTransferInput } from
  "../../../packages/application/src/action-transfer/defaults.ts";
import { resourceRefSchema } from "../../../packages/domain/src/media-ref.ts";
import { normalizeProbe } from "../../../packages/media/src/planning/probe.ts";
import { actionTransferOutputSchema } from
  "../../../packages/pipelines/src/action-transfer/contracts.ts";
import { createActionTransferDefinition } from
  "../../../packages/pipelines/src/action-transfer/definition.ts";
import { PipelineRunner } from "../../../packages/pipelines/src/runner.ts";

import {
  createUtilityFixtureActionTransferServices,
  fixtureActionTransferCapability,
} from "../../../apps/desktop/src/utility/action-transfer/fixture-services.js";
import { StandardArtifactManifestRegistry } from
  "../../../apps/desktop/src/utility/standard/media-service.js";
import { canonicalActionTransferCharacterizationJson } from
  "./action-transfer-characterization.mjs";

const stageOrder = Object.freeze([
  "setup_environment",
  "resolve_capability",
  "generate_video",
  "verify_and_publish",
  "finalize",
]);
const legacySelection = Object.freeze({
  model_id: fixtureActionTransferCapability.selection.model_id,
  provider_id: fixtureActionTransferCapability.selection.provider_id,
});
const securityModel = Object.freeze({
  capability_catalog: "verified_action_transfer_catalog",
  duration_source: "utility_owned_media_probe",
  publication: "verified_task_owned_artifacts",
  recovery: "registered_external_task_recovery",
  resource_identity: "opaque_task_resources",
  resource_selection: "single_resource_native_selection",
});
const characterBytes = new Uint8Array([1, 2, 3]);
const referenceBytes = new Uint8Array([4, 5, 6]);
const fixtureVideoBytes = new Uint8Array([7, 8, 9, 10]);

export function projectActionTransferRuntimeSelection(value) {
  if (
    JSON.stringify(value) !==
      JSON.stringify(fixtureActionTransferCapability.selection)
  ) {
    throw new Error("Action Transfer pipeline runtime selection is invalid");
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
    value?.scenario_id !== "action-transfer.duration-limit" ||
    typeof value?.task_id !== "string" ||
    typeof value?.prompt !== "string" ||
    value.prompt.trim().length === 0 ||
    value?.reference_duration_seconds !== 30.9 ||
    JSON.stringify(value.selection) !== JSON.stringify(legacySelection)
  ) throw new Error("Action Transfer pipeline Action Transfer input fixture is invalid");
  const characterImage = resourceRefSchema.parse(value.character_image);
  const referenceVideo = resourceRefSchema.parse(value.reference_video);
  if (
    characterImage.task_id !== value.task_id ||
    referenceVideo.task_id !== value.task_id ||
    characterImage.id === referenceVideo.id ||
    characterImage.digest !== sha256(characterBytes) ||
    referenceVideo.digest !== sha256(referenceBytes)
  ) throw new Error("Action Transfer pipeline Action Transfer resource fixture is invalid");
  return Object.freeze({
    ...value,
    character_image: characterImage,
    reference_video: referenceVideo,
  });
}

function videoProbe(duration) {
  return normalizeProbe({
    format: { duration: String(duration), format_name: "mp4" },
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
    [fixture.character_image.id, "resource:character-image"],
    [fixture.reference_video.id, "resource:reference-video"],
  ]);
  const resources = new Map([
    [fixture.character_image.id, {
      bytes: characterBytes,
      mediaType: "image/png",
      reference: fixture.character_image,
    }],
    [fixture.reference_video.id, {
      bytes: referenceBytes,
      mediaType: "video/mp4",
      reference: fixture.reference_video,
    }],
  ]);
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
        throw new Error("Action Transfer pipeline fixture artifact owner mismatch");
      }
      const existing = records.find((entry) => entry.path === request.path);
      if (existing !== undefined) return existing;
      const bytes = new Uint8Array(request.bytes);
      const entry = {
        created_at: "2026-08-04T00:00:00.000Z",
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
      if (!Object.hasOwn(reference, "kind")) {
        const resource = resources.get(reference.id);
        if (resource === undefined) throw new Error("Action Transfer pipeline fixture resource is missing");
        return {
          bytes: new Uint8Array(resource.bytes),
          displayName: resourceIdentity.get(reference.id),
          mediaType: resource.mediaType,
          reference: resource.reference,
          size: resource.bytes.byteLength,
        };
      }
      const artifact = artifactManifest.resolve(reference);
      if (artifact === undefined) throw new Error("Action Transfer pipeline fixture artifact is missing");
      const bytes = bytesByPath.get(artifact.path);
      if (bytes === undefined) throw new Error("Action Transfer pipeline fixture artifact bytes are missing");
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
    clock: { now: () => new Date("2026-08-04T00:00:00.000Z") },
    media: { probe: async () => videoProbe(fixture.reference_duration_seconds) },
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
  const base = createUtilityFixtureActionTransferServices({
    artifactManifest,
    artifactStore,
    fixtureCapabilityAudit: (entry) => audit.push(entry),
    fixtureVideoBytes,
    generationMedia,
    media: standard.media,
    standard,
  });
  const services = Object.freeze({
    ...base,
    capabilities: Object.freeze({
      async resolve(request, signal) {
        const resolved = await base.capabilities.resolve(request, signal);
        record(
          "resolve_capability",
          `capability.resolve:action_transfer:${resolved.provider_duration_seconds}`,
        );
        return resolved;
      },
    }),
    generation: Object.freeze({
      async generate(request, signal, runtime) {
        const generated = await base.generation.generate(request, signal, runtime);
        record(
          "generate_video",
          `video.generate:${resourceIdentity.get(request.reference_video.id)}:` +
          `${resourceIdentity.get(request.character_image.id)}:` +
          `${request.provider_duration_seconds}`,
        );
        return generated;
      },
    }),
    media: Object.freeze({
      async inspectInputs(request, signal) {
        const inspection = await base.media.inspectInputs(request, signal);
        record(
          "setup_environment",
          `inputs.inspect:${resourceIdentity.get(request.character_image.id)}:` +
          `${resourceIdentity.get(request.reference_video.id)}:` +
          `${inspection.reference_window_seconds}`,
        );
        return inspection;
      },
      async publishFinal(request, signal) {
        const published = await base.media.publishFinal(request, signal);
        record("verify_and_publish", "video.publish");
        return published;
      },
    }),
  });
  const input = createActionTransferInput({
    character_image: fixture.character_image,
    parameters: {},
    prompt: fixture.prompt,
    reference_video: fixture.reference_video,
    schema_version: 2,
    selection: fixtureActionTransferCapability.selection,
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
    throw new Error("Action Transfer pipeline TypeScript stage trace is incomplete");
  }
  const operations = new Map(stageOrder.map((stage) => [stage, []]));
  for (const call of calls) operations.get(call.stage).push(call.operation);
  return stageOrder.map((stage) => ({ operations: operations.get(stage), stage }));
}

export async function runActionTransferTypescriptCharacterization(value) {
  const fixture = requireFixture(value);
  const harness = createHarness(fixture);
  const result = await harness.runner.run({
    definition: createActionTransferDefinition(),
    input: harness.input,
    services: harness.services,
    signal: new AbortController().signal,
    taskId: fixture.task_id,
  });
  const output = actionTransferOutputSchema.parse(result.output);
  const inputSelection = projectActionTransferRuntimeSelection(harness.input.selection);
  const outputSelection = projectActionTransferRuntimeSelection(output.selection);
  if (harness.audit.length !== 1) {
    throw new Error("Action Transfer pipeline TypeScript capability audit is invalid");
  }
  const generation = harness.audit[0];
  const normalizedResourceIds = generation.resource_ids.map((id) => {
    const normalized = harness.resourceIdentity.get(id);
    if (normalized === undefined) throw new Error("Action Transfer pipeline provider audit resource is unknown");
    return normalized;
  });
  return {
    audit: {
      network_calls: generation.network ? 1 : 0,
      paid_provider_calls: generation.paid ? 1 : 0,
      video_generate: {
        capability: "action_transfer",
        operation: generation.operation,
        provider_duration_seconds: output.provider_duration_seconds,
        reference_window_seconds: output.reference_window_seconds,
        resource_ids: normalizedResourceIds,
        roles: ["first_clip", "reference_image"],
        selection: outputSelection,
      },
    },
    implementation: "typescript",
    input: {
      character_image: harness.resourceIdentity.get(harness.input.character_image.id),
      declared_reference_duration_seconds: fixture.reference_duration_seconds,
      prompt: harness.input.prompt,
      reference_video: harness.resourceIdentity.get(harness.input.reference_video.id),
      selection: inputSelection,
    },
    output: {
      character_image: harness.resourceIdentity.get(output.character_image.id),
      pipeline: `${output.pipeline.id}@${output.pipeline.version}`,
      prompt: output.prompt,
      provider_duration_seconds: output.provider_duration_seconds,
      reference_video: harness.resourceIdentity.get(output.reference_video.id),
      reference_window_seconds: output.reference_window_seconds,
      selection: outputSelection,
      source: output.source,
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
      "Usage: run-action-transfer-typescript.mjs --input <path> --output <path> --work-root <path>",
    );
  }
  const inputPath = resolve(args[inputFlag + 1]);
  const outputPath = resolve(args[outputFlag + 1]);
  await mkdir(resolve(args[workRootFlag + 1]), { recursive: true });
  const result = await runActionTransferTypescriptCharacterization(
    JSON.parse(await readFile(inputPath, "utf8")),
  );
  await mkdir(dirname(outputPath), { recursive: true });
  const temporaryPath = `${outputPath}.tmp`;
  await writeFile(
    temporaryPath,
    canonicalActionTransferCharacterizationJson(result),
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

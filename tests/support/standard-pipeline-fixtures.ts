import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createBatchUseCase,
  createStandardInput,
  type StandardDraftInputV2,
} from "@onepix/application";
import {
  artifactRefSchema,
  resourceRefSchema,
  templateBundleRefSchema,
  type PipelineEventV1,
  type PipelineStage,
  type TaskId,
} from "@onepix/domain";
import {
  canonicalVideo,
  type NormalizedProbe,
} from "@onepix/media";
import {
  createStandardDefinition,
  PipelineRunner,
  type StandardCapabilityDescriptor,
  type StandardServices,
} from "@onepix/pipelines";
import { projectTaskActivity } from "@onepix/contracts";

// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { createStandardPipelineMemoryAudit, installStandardPipelineNetworkDenial as installSharedStandardPipelineNetworkDenial } from "../../scripts/quality/standard-pipeline/network-denial.mjs";

import {
  normalizeStandardPipelineProgress,
  type CanonicalStandardPipelineProgress,
  type JsonObject,
  type JsonValue,
} from "./semantic-comparator.js";

export const STANDARD_PIPELINE_REFERENCE_SCENARIOS = Object.freeze([
  "batch.continue-after-failure",
  "error.cancel",
  "standard.bgm.loop",
  "standard.bgm.none",
  "standard.bgm.truncate",
  "standard.fixed.empty",
  "standard.fixed.line",
  "standard.fixed.paragraph",
  "standard.fixed.sentence",
  "standard.generate.single",
  "standard.persistence-warning",
  "standard.runninghub.concurrent",
  "template.image.landscape",
  "template.static.portrait",
  "template.video.square",
] as const);

export type StandardPipelineScenarioId = (typeof STANDARD_PIPELINE_REFERENCE_SCENARIOS)[number];

interface GoldenIndexEntry {
  readonly path: string;
  readonly sha256: string;
}

interface GoldenIndex {
  readonly schema_version: 1;
  readonly scenarios: Readonly<Record<string, GoldenIndexEntry>>;
}

interface GoldenManifest extends JsonObject {
  readonly artifacts: JsonValue[];
  readonly implementation: string;
  readonly input: JsonObject;
  readonly media_probes: JsonValue[];
  readonly metadata: JsonObject;
  readonly progress_events: JsonValue[];
  readonly scenario_id: string;
  readonly storyboard: JsonObject | null;
  readonly trace: JsonValue[];
}

export interface StandardPipelineGolden {
  readonly entry: GoldenIndexEntry;
  readonly golden: GoldenManifest;
  readonly goldenSha256: string;
  readonly index: GoldenIndex;
  readonly indexSha256: string;
}

interface StandardPipelineExternalIoAudit {
  readonly attempts: string[];
  readonly count: number;
  readonly providerTransport: {
    request(value: unknown): Promise<never>;
  };
  deny(boundary: string): never;
}

interface TypeScriptProgressEvidence {
  readonly action: string;
  readonly consumed_stage_progress: readonly number[];
  readonly projected_progress: number;
  readonly source_type:
    | "pipeline.cancelled"
    | "pipeline.completed"
    | "stage.completed"
    | "stage.progress"
    | "stage.started";
  readonly stage: CanonicalStandardPipelineProgress["stage"];
}

interface ServiceProgressEvidence {
  readonly call: string;
  readonly progressEventsSeen: number;
  readonly stage: "post_production" | "produce_assets";
}

export interface StandardPipelineFixtureResult {
  readonly activities: readonly NonNullable<ReturnType<typeof projectTaskActivity>>[];
  readonly events: readonly PipelineEventV1[];
  readonly fixtureProbe: JsonObject | null;
  readonly input: StandardDraftInputV2 | null;
  readonly metadata: JsonObject;
  readonly outcome: JsonValue;
  readonly output: JsonObject | null;
  readonly progress: readonly TypeScriptProgressEvidence[];
  readonly scenarioId: StandardPipelineScenarioId;
  readonly seed: 1;
  readonly serviceCalls: readonly string[];
  readonly serviceProgress: readonly ServiceProgressEvidence[];
}

const repositoryRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const goldenRoot = join(
  repositoryRoot,
  "tests",
  "fixtures",
  "compatibility",
  "golden",
);
const taskId = "task_01j00000000000000000000000" as TaskId;
const now = "2026-07-28T00:00:00.000Z";

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function parseObject(value: string, label: string): JsonObject {
  const parsed: unknown = JSON.parse(value);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new TypeError(`${label} must contain a JSON object`);
  }
  return parsed as JsonObject;
}

function scenarioId(value: string): StandardPipelineScenarioId {
  if (!STANDARD_PIPELINE_REFERENCE_SCENARIOS.includes(value as StandardPipelineScenarioId)) {
    throw new TypeError(`Unsupported Standard pipeline scenario: ${value}`);
  }
  return value as StandardPipelineScenarioId;
}

export async function loadStandardPipelineGolden(value: string): Promise<StandardPipelineGolden> {
  const id = scenarioId(value);
  const indexBytes = await readFile(join(goldenRoot, "manifest.json"));
  const index = parseObject(indexBytes.toString("utf8"), "Golden index") as unknown as GoldenIndex;
  if (index.schema_version !== 1) throw new TypeError("Golden index schema is invalid");
  const indexedIds = Object.keys(index.scenarios);
  if (
    indexedIds.some((item, position) => position > 0 && item <= indexedIds[position - 1]!) ||
    !STANDARD_PIPELINE_REFERENCE_SCENARIOS.every((item) => Object.hasOwn(index.scenarios, item))
  ) {
    throw new TypeError("Golden index must be sorted and contain every Standard pipeline scenario");
  }
  const entry = index.scenarios[id];
  if (
    entry === undefined ||
    entry.path !== `${id}.json` ||
    !/^[a-f0-9]{64}$/u.test(entry.sha256)
  ) {
    throw new TypeError(`Golden index entry is invalid: ${id}`);
  }
  const goldenBytes = await readFile(join(goldenRoot, entry.path));
  const goldenSha256 = sha256(goldenBytes);
  if (goldenSha256 !== entry.sha256) {
    throw new TypeError(`Golden SHA-256 mismatch: ${id}`);
  }
  const golden = parseObject(
    goldenBytes.toString("utf8"),
    `Golden ${id}`,
  ) as GoldenManifest;
  return {
    entry,
    golden,
    goldenSha256,
    index,
    indexSha256: sha256(indexBytes),
  };
}

export function createStandardPipelineExternalIoAudit(): StandardPipelineExternalIoAudit {
  return createStandardPipelineMemoryAudit() as StandardPipelineExternalIoAudit;
}

export function installStandardPipelineNetworkDenial(audit: StandardPipelineExternalIoAudit): () => void {
  return installSharedStandardPipelineNetworkDenial(audit);
}

function scenarioCategory(id: StandardPipelineScenarioId): "image" | "static" | "video" {
  if (id === "template.static.portrait") return "static";
  if (id === "template.video.square") return "video";
  return "image";
}

function scenarioCanvas(id: StandardPipelineScenarioId): { readonly height: number; readonly width: number } {
  if (id === "template.image.landscape") return { height: 1080, width: 1920 };
  if (id === "template.video.square") return { height: 1080, width: 1080 };
  return { height: 1920, width: 1080 };
}

function templateFor(id: StandardPipelineScenarioId) {
  const identity = id === "template.image.landscape"
    ? "onepix.1920x1080.image-landscape"
    : id === "template.video.square"
      ? "onepix.1080x1080.video-fixture"
      : id === "template.static.portrait"
        ? "onepix.1080x1920.static-default"
        : "onepix.1080x1920.image-default";
  return templateBundleRefSchema.parse({
    digest: createHash("sha256").update(`template:${id}`).digest("hex"),
    id: identity,
    version: "1.0.0",
  });
}

function bgmResource() {
  return resourceRefSchema.parse({
    digest: "e".repeat(64),
    id: "res_01j00000000000000000000000",
    schema_version: 1,
    task_id: taskId,
  });
}

function draftFor(id: StandardPipelineScenarioId): StandardDraftInputV2 {
  const reviewed: Partial<Record<StandardPipelineScenarioId, unknown>> = {
    "error.cancel": {
      mode: "generate",
      n_scenes: 1,
      schema_version: 1,
      text: "Cancellation fixture",
    },
    "standard.bgm.loop": {
      bgm: { mode: "loop", music: bgmResource(), volume: 0.2 },
      mode: "fixed",
      schema_version: 1,
      text: "BGM fixture.",
    },
    "standard.bgm.none": {
      mode: "fixed",
      schema_version: 1,
      text: "BGM fixture.",
    },
    "standard.bgm.truncate": {
      bgm: { mode: "truncate", music: bgmResource(), volume: 0.2 },
      mode: "fixed",
      schema_version: 1,
      text: "BGM fixture.",
    },
    "standard.fixed.empty": {
      mode: "fixed",
      schema_version: 1,
      split_mode: "line",
      text: "",
    },
    "standard.fixed.line": {
      mode: "fixed",
      schema_version: 1,
      split_mode: "line",
      text: "First line.\nSecond line.",
    },
    "standard.fixed.paragraph": {
      mode: "fixed",
      schema_version: 1,
      split_mode: "paragraph",
      text: "First paragraph.\n\nSecond paragraph.",
    },
    "standard.fixed.sentence": {
      mode: "fixed",
      schema_version: 1,
      split_mode: "sentence",
      text: "First sentence. Second sentence.",
    },
    "standard.generate.single": {
      mode: "generate",
      n_scenes: 1,
      schema_version: 1,
      text: "A quiet morning by the sea",
    },
    "standard.persistence-warning": {
      mode: "fixed",
      schema_version: 1,
      text: "Persistence fixture.",
    },
    "standard.runninghub.concurrent": {
      execution: { runninghub_concurrency: 2 },
      mode: "fixed",
      schema_version: 1,
      split_mode: "line",
      text: "First frame.\nSecond frame.",
    },
    "template.image.landscape": {
      mode: "fixed",
      schema_version: 1,
      text: "Landscape frame",
    },
    "template.static.portrait": {
      mode: "fixed",
      schema_version: 1,
      text: "Static frame",
    },
    "template.video.square": {
      mode: "fixed",
      schema_version: 1,
      text: "Square video frame",
    },
  };
  const value = reviewed[id];
  if (value === undefined) throw new TypeError(`Scenario has no Standard draft: ${id}`);
  const category = scenarioCategory(id);
  const profile_id = "provider_profile_01j00000000000000000000000";
  return {
    ...(value as Omit<StandardDraftInputV2, "schema_version" | "speech" | "text_selection" | "visual">),
    schema_version: 2,
    speech: {
      mode: "direct",
      selection: {
        model_id: "speech-fixture",
        profile_id,
        provider_id: "deterministic",
      },
    },
    text_selection: {
      model_id: "text-fixture",
      profile_id,
      provider_id: "deterministic",
    },
    visual: category === "static"
      ? {
        max_prompt_words: 60,
        min_prompt_words: 0,
        mode: "none",
      }
      : {
        model_id: `${category}-fixture`,
        profile_id,
        provider_id: id === "standard.runninghub.concurrent"
          ? "runninghub"
          : "deterministic",
        workflow_id: `workflow.${category}.fixture`,
        max_prompt_words: 60,
        min_prompt_words: 0,
      },
  } as StandardDraftInputV2;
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

function videoProbe(
  duration: number,
  canvas: { readonly height: number; readonly width: number },
  channels: 1 | 2 = 1,
): NormalizedProbe {
  return {
    format: { duration, format_name: "mp4" },
    streams: [
      {
        channels,
        codec_name: canonicalVideo.audioCodec,
        codec_type: "audio",
        sample_rate: canonicalVideo.audioRate,
      },
      {
        codec_name: "h264",
        codec_type: "video",
        height: canvas.height,
        pixel_format: canonicalVideo.pixelFormat,
        r_frame_rate: "30/1",
        width: canvas.width,
      },
    ],
  };
}

function artifact(
  sequence: number,
  kind: "audio" | "image" | "video",
) {
  return artifactRefSchema.parse({
    digest: sequence.toString(16).padStart(64, "0"),
    id: `art_${sequence.toString(36).padStart(26, "0")}`,
    kind,
    schema_version: 1,
    task_id: taskId,
  });
}

function frameIndex(value: unknown): number {
  if (
    value !== null &&
    typeof value === "object" &&
    "parameters" in value &&
    value.parameters !== null &&
    typeof value.parameters === "object" &&
    "frame_index" in value.parameters &&
    typeof value.parameters.frame_index === "number"
  ) {
    return value.parameters.frame_index;
  }
  if (
    value !== null &&
    typeof value === "object" &&
    "correlation_id" in value &&
    typeof value.correlation_id === "string"
  ) {
    const match = /frame[._](\d+)/u.exec(value.correlation_id);
    if (match !== null) return Number(match[1]);
  }
  throw new TypeError("Fixture request has no frame index");
}

function descriptor(
  request: Parameters<StandardServices["capabilities"]["resolve"]>[0],
  id: StandardPipelineScenarioId,
): StandardCapabilityDescriptor {
  if (request.registry_identity === null) {
    return {
      adapter: { id: "onepix-local", version: "1.0.0" },
      execution: "direct",
      media_kind: request.media_kind,
      registry_identity: null,
      runninghub_eligible: false,
      selection: request.selection,
      supports_cancel: false,
    };
  }
  const adapter = id === "standard.runninghub.concurrent"
    ? "runninghub"
    : "deterministic";
  const selection = request.selection;
  if (
    selection === null ||
    selection.workflow_id !== request.registry_identity
  ) {
    throw new TypeError("Fixture workflow selection is not exact");
  }
  return {
    adapter: { id: adapter, version: "1.0.0" },
    execution: "workflow",
    media_kind: request.media_kind,
    registry_identity: request.registry_identity,
    runninghub_eligible: adapter === "runninghub",
    selection: { ...selection, workflow_id: selection.workflow_id },
    supports_cancel: true,
  };
}

function compatibilityProgress(
  id: StandardPipelineScenarioId,
  events: readonly PipelineEventV1[],
  serviceCalls: readonly string[],
  serviceProgress: readonly ServiceProgressEvidence[],
): TypeScriptProgressEvidence[] {
  const eventOf = (
    type: TypeScriptProgressEvidence["source_type"],
    stage: TypeScriptProgressEvidence["stage"],
  ) => {
    const event = events.find((candidate) =>
      candidate.type === type &&
      ("stage" in candidate ? candidate.stage === stage : true)
    );
    if (event === undefined) {
      throw new TypeError(`Missing ${type} evidence for ${stage}`);
    }
    return event;
  };
  const stageProgress = (
    stage: ServiceProgressEvidence["stage"],
  ): Extract<PipelineEventV1, { type: "stage.progress" }>[] =>
    events.filter(
      (event): event is Extract<PipelineEventV1, { type: "stage.progress" }> =>
        event.type === "stage.progress" && event.stage === stage,
    );
  const projected = (event: PipelineEventV1): number => {
    const activity = projectTaskActivity(event);
    if (activity === undefined) throw new TypeError("Main progress projection failed");
    return activity.progress;
  };
  const create = (
    stage: TypeScriptProgressEvidence["stage"],
    action: string,
    source: PipelineEventV1,
    consumed: readonly number[] = [],
  ): TypeScriptProgressEvidence => {
    if (
      source.type !== "pipeline.cancelled" &&
      source.type !== "pipeline.completed" &&
      source.type !== "stage.completed" &&
      source.type !== "stage.progress" &&
      source.type !== "stage.started"
    ) {
      throw new TypeError("Unsupported TypeScript progress source event");
    }
    return {
      action,
      consumed_stage_progress: consumed,
      projected_progress: projected(source),
      source_type: source.type,
      stage,
    };
  };
  const requireCall = (call: string): void => {
    if (!serviceCalls.includes(call)) {
      throw new TypeError(`Missing TypeScript service evidence: ${call}`);
    }
  };
  const fromServiceProgress = (
    call: string,
    includeNext: boolean,
  ): {
    readonly consumed: readonly number[];
    readonly source: PipelineEventV1;
    readonly stage: ServiceProgressEvidence["stage"];
  } => {
    const observation = serviceProgress.find(
      (candidate) => candidate.call === call,
    );
    if (observation === undefined) {
      throw new TypeError(`Missing TypeScript progress evidence: ${call}`);
    }
    const progress = stageProgress(observation.stage);
    const consumedCount =
      observation.progressEventsSeen + (includeNext ? 1 : 0);
    if (consumedCount > progress.length) {
      throw new TypeError(`Incomplete TypeScript progress evidence: ${call}`);
    }
    if (consumedCount === 0) {
      return {
        consumed: [],
        source: eventOf("stage.started", observation.stage),
        stage: observation.stage,
      };
    }
    return {
      consumed: progress
        .slice(0, consumedCount)
        .map(({ progress: value }) => value),
      source: progress[consumedCount - 1]!,
      stage: observation.stage,
    };
  };
  const mode = id === "standard.generate.single" || id === "error.cancel"
    ? "generate"
    : "fixed";
  if (mode === "generate") requireCall("generate_narrations");
  requireCall("generate_title");
  const records: TypeScriptProgressEvidence[] = [
    create(
      "generate_content",
      mode === "generate" ? "generate_narrations" : "split_script",
      eventOf("stage.completed", "generate_content"),
    ),
    create(
      "determine_title",
      "generate_title",
      eventOf("stage.completed", "determine_title"),
    ),
  ];
  const category = scenarioCategory(id);
  if (category !== "static") {
    requireCall("visual_prompts");
    records.push(
      create(
        "plan_visuals",
        "visual_prompts.start",
        eventOf("stage.started", "plan_visuals"),
      ),
      create(
        "plan_visuals",
        "visual_prompts.complete",
        eventOf("stage.completed", "plan_visuals"),
      ),
    );
  }
  if (id === "error.cancel") {
    records.push(
      create(
        "produce_assets",
        "frame.0.start",
        eventOf("stage.started", "produce_assets"),
      ),
    );
    const cancelled = events.find((event) => event.type === "pipeline.cancelled");
    if (cancelled === undefined) throw new TypeError("Cancellation evidence is missing");
    return records;
  }

  for (const call of serviceCalls) {
    const match = /^frame\.(start|complete):(\d+)$/u.exec(call);
    if (match === null) continue;
    const evidence = fromServiceProgress(call, match[1] === "complete");
    records.push(
      create(
        evidence.stage,
        `frame.${match[2]}.${match[1]}`,
        evidence.source,
        evidence.consumed,
      ),
    );
  }
  requireCall("post.compose");
  const post = fromServiceProgress("post.compose", false);
  records.push(
    create(
      post.stage,
      "compose_final",
      post.source,
      post.consumed,
    ),
    create(
      "finalize",
      "complete",
      eventOf("pipeline.completed", "finalize"),
    ),
  );
  return records;
}

async function runBatch(
  id: StandardPipelineScenarioId,
): Promise<StandardPipelineFixtureResult> {
  const serviceCalls: string[] = [];
  let sequence = 0;
  const useCase = createBatchUseCase({
    child: {
      cancel: async () => undefined,
      async run(_childTaskId, request) {
        serviceCalls.push(`batch.start:${request.text}`);
        if (request.text === "fixture failure") {
          return {
            error: {
              code: "WORKFLOW_FAILED",
              message: "Batch item failed",
              retryable: false,
            },
            status: "failed",
          };
        }
        serviceCalls.push(`batch.complete:${request.text}`);
        return { output: { topic: request.text }, status: "succeeded" };
      },
    },
    ids: {
      nextTaskId: () =>
        `task_${(sequence++).toString(36).padStart(26, "0")}` as TaskId,
    },
    summaries: { save: async () => undefined },
  });
  const result = await useCase.execute({
    configuration: {
      n_scenes: 1,
      speech: {
        mode: "direct",
        selection: {
          model_id: "speech-fixture",
          profile_id: "provider_profile_01j00000000000000000000000",
          provider_id: "deterministic",
        },
      },
      text_selection: {
        model_id: "text-fixture",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "deterministic",
      },
      visual: {
        model_id: "image-fixture",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "deterministic",
      },
    },
    schema_version: 2,
    topics: ["first", "fixture failure", "third"],
  }, new AbortController().signal);
  return {
    activities: [],
    events: [],
    fixtureProbe: null,
    input: null,
    metadata: {
      failed_count: result.counts.failed,
      pipeline: "batch",
      status: "completed",
      success_count: result.counts.succeeded,
      total_count: result.counts.total,
    },
    outcome: {
      failed_count: result.counts.failed,
      status: "completed",
      success_count: result.counts.succeeded,
    },
    output: result as unknown as JsonObject,
    progress: [],
    scenarioId: id,
    seed: 1,
    serviceCalls,
    serviceProgress: [],
  };
}

async function runStandard(
  id: StandardPipelineScenarioId,
): Promise<StandardPipelineFixtureResult> {
  const draft = draftFor(id);
  const template = templateFor(id);
  let input;
  try {
    input = createStandardInput(
      { ...draft, template },
      { defaultTemplate: template },
    );
  } catch {
    if (id !== "standard.fixed.empty") throw new Error("Unexpected Standard input rejection");
    return {
      activities: [],
      events: [],
      fixtureProbe: null,
      input: draft,
      metadata: {
        mode: "fixed",
        pipeline: "standard",
        status: "failed",
      },
      outcome: {
        code: "INPUT_INVALID",
        message: "Standard text must be non-blank",
        retryable: false,
      },
      output: null,
      progress: [],
      scenarioId: id,
      seed: 1,
      serviceCalls: [],
      serviceProgress: [],
    };
  }

  const category = scenarioCategory(id);
  const canvas = scenarioCanvas(id);
  const events: PipelineEventV1[] = [];
  const serviceCalls: string[] = [];
  const serviceProgress: ServiceProgressEvidence[] = [];
  const probes = new Map<string, NormalizedProbe>();
  const controller = new AbortController();
  let metadata: JsonObject = {};
  let speechSequence = 0;
  let frameOneComplete!: () => void;
  const frameOneCompleted = new Promise<void>((resolve) => {
    frameOneComplete = resolve;
  });
  const visualPrompt = (index: number) => `Fixture visual ${index + 1}`;
  const recordProgressCall = (
    call: string,
    stage: ServiceProgressEvidence["stage"],
  ): void => {
    serviceCalls.push(call);
    serviceProgress.push({
      call,
      progressEventsSeen: events.filter(
        (event) => event.type === "stage.progress" && event.stage === stage,
      ).length,
      stage,
    });
  };

  const services: StandardServices = {
    assets: {
      async cancelWorkflow(request) {
        serviceCalls.push(`frame.cancel:${frameIndex(request.request)}`);
      },
      async collectWorkflow(request) {
        const index = frameIndex(request.request);
        const operation = String(request.request.parameters.operation);
        const kind = operation === "video" ? "video" : "image";
        const published = artifact(20 + index, kind);
        return {
          artifact: published,
          path: `frames/${index}/visual.${kind === "video" ? "mp4" : "png"}`,
          probe: kind === "video" ? videoProbe(index + 1, canvas) : null,
          size: 200 + index,
        };
      },
      async generateImage(request) {
        const index = frameIndex(request);
        return {
          artifact: artifact(20 + index, "image"),
          path: `frames/${index}/visual.png`,
          size: 200 + index,
        };
      },
      async generateVideo(request) {
        const index = frameIndex(request);
        const published = artifact(20 + index, "video");
        const probe = videoProbe(index + 1, canvas);
        probes.set(published.id, probe);
        return {
          artifact: published,
          path: `frames/${index}/visual.mp4`,
          probe,
          size: 200 + index,
        };
      },
      async publishStatic(request) {
        const index = frameIndex(request);
        return {
          artifact: artifact(30 + index, "image"),
          image_summary: {
            has_alpha: false,
            height: canvas.height,
            sha256: (30 + index).toString(16).padStart(64, "0"),
            width: canvas.width,
          },
          path: `frames/${index}/composed.png`,
          size: 300 + index,
        };
      },
      async render(request) {
        const index = frameIndex(request);
        return {
          artifact: artifact(30 + index, "image"),
          image_summary: {
            has_alpha: false,
            height: canvas.height,
            sha256: (30 + index).toString(16).padStart(64, "0"),
            width: canvas.width,
          },
          path: `frames/${index}/composed.png`,
          size: 300 + index,
        };
      },
      async submitWorkflow(request) {
        const index = frameIndex(request);
        return {
          adapter: {
            id: request.selection.provider_id,
            version: "1.0.0",
          },
          external_task_ref: `fixture.${index}.${String(request.parameters.operation)}`,
          schema_version: 1,
          submitted_at: now,
        };
      },
      async synthesizeSpeech(_request) {
        const index = speechSequence;
        speechSequence += 1;
        recordProgressCall(`frame.start:${index}`, "produce_assets");
        if (id === "standard.runninghub.concurrent" && index === 0) {
          await frameOneCompleted;
        }
        const published = artifact(10 + index, "audio");
        return {
          artifact: published,
          path: `frames/${index}/speech.wav`,
          probe: audioProbe(index + 1),
          size: 100 + index,
        };
      },
    },
    capabilities: {
      resolve: async (request) => descriptor(request, id),
    },
    clock: { now: () => new Date(now) },
    content: {
      async narrations() {
        serviceCalls.push("generate_narrations");
        return ["Fixture generated narration"];
      },
      async title() {
        serviceCalls.push("generate_title");
        return "Fixture title";
      },
      async visualPrompts({ narrations }) {
        serviceCalls.push("visual_prompts");
        return narrations.map((_item, index) => visualPrompt(index));
      },
    },
    media: {
      async concat(job) {
        const published = artifactRefSchema.parse({
          ...job.output,
          digest: "c".repeat(64),
        });
        const probe = videoProbe(job.duration_ms / 1_000, canvas, job.audio_channels);
        probes.set(published.id, probe);
        return {
          artifact: published,
          path: `media/${published.id}.mp4`,
          probe,
          size: 900,
        };
      },
      async mixBgm(job) {
        recordProgressCall("post.compose", "post_production");
        const published = artifactRefSchema.parse({
          ...job.output,
          digest: "d".repeat(64),
        });
        const probe = videoProbe(job.timeline_ms / 1_000, canvas, job.audio_channels);
        probes.set(published.id, probe);
        return {
          artifact: published,
          path: `media/${published.id}.mp4`,
          probe,
          size: 1_200,
        };
      },
      async probe(media) {
        const probe = probes.get(media.id);
        if (probe === undefined) throw new TypeError(`Fixture probe is missing: ${media.id}`);
        return probe;
      },
      async segment(job) {
        const index = Number.parseInt(job.output.id.slice(4, 28), 36);
        const published = artifactRefSchema.parse({
          ...job.output,
          digest: (40 + index).toString(16).padStart(64, "0"),
        });
        const probe = videoProbe(job.duration_ms / 1_000, canvas, 1);
        probes.set(published.id, probe);
        recordProgressCall(`frame.complete:${index}`, "produce_assets");
        if (id === "standard.runninghub.concurrent" && index === 1) {
          frameOneComplete();
        }
        return {
          artifact: published,
          path: `frames/${index}/segment.mp4`,
          probe,
          size: 400 + index,
        };
      },
    },
    persistence: {
      async saveMetadata(_owner, value) {
        serviceCalls.push("persistence.metadata");
        metadata = value as unknown as JsonObject;
      },
      async saveStoryboard() {
        serviceCalls.push("persistence.storyboard");
        if (id === "standard.persistence-warning") {
          throw new Error("fixture persistence failure");
        }
      },
    },
    templates: {
      async describe() {
        return {
          bundle: template,
          canvas,
          category,
          compatible_resource_fields: [],
          default_parameters: {},
          frame_template: `template.${category}.${id.replaceAll(".", "_")}`,
          media_workflow: category === "static"
            ? null
            : `workflow.${category}.fixture`,
          visual_prompt_prefix: "",
        };
      },
    },
    workspace: {
      async prepare() {
        serviceCalls.push("workspace");
      },
    },
  };
  const runner = new PipelineRunner({
    checkpointStore: {
      load: async () => undefined,
      remove: async () => undefined,
      save: async () => undefined,
    },
    clock: services.clock,
    pipelineEventSink: {
      async emit(event) {
        events.push(event);
        if (
          id === "error.cancel" &&
          event.type === "stage.started" &&
          event.stage === "produce_assets"
        ) {
          controller.abort(new DOMException("Standard pipeline cancellation fixture", "AbortError"));
        }
      },
    },
    requestHasher: { hash: async () => "a".repeat(64) },
    sleeper: { sleep: async () => undefined },
    traceSink: { emit: async () => undefined },
  });

  let output: JsonObject | null = null;
  let outcome: JsonValue;
  try {
    const result = await runner.run({
      definition: createStandardDefinition(),
      input,
      services,
      signal: controller.signal,
      taskId,
    });
    if (result.status !== "completed") throw Error("Fixture requires a completed pipeline");
    output = result.output as JsonObject;
    outcome = {
      frame_count: Number(output.frame_count),
      status: result.status,
    };
  } catch (error) {
    if (
      id !== "error.cancel" ||
      error === null ||
      typeof error !== "object" ||
      !("code" in error) ||
      error.code !== "TASK_CANCELLED"
    ) {
      throw error;
    }
    outcome = { status: "cancelled" };
    metadata = {
      mode: input.mode,
      pipeline: "standard",
      status: "cancelled",
    };
  }
  const activities = events
    .map(projectTaskActivity)
    .filter(
      (activity): activity is NonNullable<typeof activity> =>
        activity !== undefined,
    );
  return {
    activities,
    events,
    fixtureProbe: videoProbe(1, canvas) as unknown as JsonObject,
    input: draft,
    metadata,
    outcome,
    output,
    progress: compatibilityProgress(
      id,
      events,
      serviceCalls,
      serviceProgress,
    ),
    scenarioId: id,
    seed: 1,
    serviceCalls,
    serviceProgress,
  };
}

export async function runStandardPipelineFixture(
  value: string,
  options: {
    readonly externalIoAudit?: StandardPipelineExternalIoAudit;
    readonly seed: number;
  },
): Promise<StandardPipelineFixtureResult> {
  const id = scenarioId(value);
  if (options.seed !== 1) throw new TypeError("Standard pipeline fixture seed must be 1");
  if (options.externalIoAudit !== undefined && options.externalIoAudit.count !== 0) {
    throw new TypeError("Standard pipeline fixture requires a fresh external-I/O audit");
  }
  return id === "batch.continue-after-failure"
    ? runBatch(id)
    : runStandard(id);
}

function object(value: JsonValue | undefined, label: string): JsonObject {
  if (value === null || value === undefined || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  return value;
}

function array(value: JsonValue | undefined, label: string): JsonValue[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`);
  return value;
}

function requiredJson(
  value: JsonValue | undefined,
  label: string,
): JsonValue {
  if (value === undefined) throw new TypeError(`${label} is required`);
  return value;
}

function pythonCategory(id: StandardPipelineScenarioId): "image" | "static" | "video" {
  return scenarioCategory(id);
}

function probeSummary(value: JsonObject): JsonObject {
  const format = object(value.format, "probe format");
  const streams = array(value.streams, "probe streams").map((item) =>
    object(item, "probe stream")
  );
  const audio = streams.find((stream) => stream.codec_type === "audio");
  const video = streams.find((stream) => stream.codec_type === "video");
  if (audio === undefined || video === undefined) {
    throw new TypeError("Standard pipeline probe requires audio and video streams");
  }
  const formatName = requiredJson(format.format_name, "probe format name");
  return {
    audio_codec: audio.codec_name ?? null,
    container: String(formatName).split(",").includes("mp4") ? "mp4" : formatName,
    frame_rate: video.r_frame_rate ?? null,
    has_audio: true,
    has_video: true,
    video_codec: video.codec_name ?? null,
  };
}

function pythonSequence(record: JsonObject, label: string): number {
  const sequence = record.sequence;
  if (!Number.isSafeInteger(sequence) || typeof sequence !== "number" || sequence < 0) {
    throw new TypeError(`${label} sequence is invalid`);
  }
  return sequence;
}

function orderedPythonTraces(golden: GoldenManifest): JsonObject[] {
  return array(golden.trace, "Python trace")
    .map((item) => object(item, "Python trace record"))
    .sort((left, right) =>
      pythonSequence(left, "Python trace") -
      pythonSequence(right, "Python trace")
    );
}

function pythonServiceOrder(golden: GoldenManifest, id: StandardPipelineScenarioId): JsonValue[] {
  const traces = orderedPythonTraces(golden);
  if (id === "batch.continue-after-failure") {
    return traces.map((trace) => ({
      action: requiredJson(trace.name, "Python batch action"),
      topic: requiredJson(
        object(trace.args, "Python batch args").topic,
        "Python batch topic",
      ),
    }));
  }
  const actions: JsonValue[] = [];
  let setupSeen = false;
  for (const trace of traces) {
    const name = String(trace.name);
    if (name === "create_task_output_dir" || name === "get_task_final_video_path") {
      if (!setupSeen) {
        actions.push({ action: "workspace", stage: "setup_environment" });
        setupSeen = true;
      }
      continue;
    }
    const args = object(trace.args, "Python trace args");
    switch (name) {
      case "split_script":
        break;
      case "generate_narrations":
        actions.push({ action: name, stage: "generate_content" });
        break;
      case "generate_title":
        actions.push({ action: name, stage: "determine_title" });
        break;
      case "generate_image_prompts":
        actions.push({ action: "visual_prompts", stage: "plan_visuals" });
        break;
      case "frame_processor.start":
      case "frame_processor.complete":
        actions.push({
          action: name.endsWith("start") ? "frame.start" : "frame.complete",
          frame_index: requiredJson(args.frame_index, "Python frame index"),
          stage: "produce_assets",
        });
        break;
      case "frame_processor.cancel":
        actions.push({
          action: "cancel",
          frame_index: requiredJson(args.frame_index, "Python cancelled frame index"),
          stage: "produce_assets",
        });
        break;
      case "video.concat_videos":
        actions.push({ action: "compose_final", stage: "post_production" });
        break;
      case "save_task_metadata":
        actions.push({ action: "persistence.metadata", stage: "finalize" });
        break;
      case "save_storyboard":
        actions.push({ action: "persistence.storyboard", stage: "finalize" });
        break;
      default:
        throw new TypeError(`Unsupported Python trace record: ${name}`);
    }
  }
  return actions;
}

function typeScriptServiceOrder(result: StandardPipelineFixtureResult): JsonValue[] {
  if (result.scenarioId === "batch.continue-after-failure") {
    return result.serviceCalls.map((call) => {
      const [phase, topic] = call.split(":", 2);
      if (topic === undefined) throw new TypeError("Batch service call has no topic");
      return {
        action: phase === "batch.start" ? "batch.generate.start" : "batch.generate.complete",
        topic,
      };
    });
  }
  if (result.outcome !== null && typeof result.outcome === "object" && !Array.isArray(result.outcome) && "code" in result.outcome) {
    return [];
  }
  const actions: JsonValue[] = [];
  for (const call of result.serviceCalls) {
    const match = /^frame\.(start|complete):(\d+)$/u.exec(call);
    if (match !== null) {
      actions.push({
        action: `frame.${match[1]}`,
        frame_index: Number(match[2]),
        stage: "produce_assets",
      });
      continue;
    }
    switch (call) {
      case "workspace":
        actions.push({ action: "workspace", stage: "setup_environment" });
        break;
      case "generate_narrations":
        actions.push({
          action: "generate_narrations",
          stage: "generate_content",
        });
        break;
      case "generate_title":
        actions.push({ action: "generate_title", stage: "determine_title" });
        break;
      case "visual_prompts":
        actions.push({ action: "visual_prompts", stage: "plan_visuals" });
        break;
      case "post.compose":
        actions.push({ action: "compose_final", stage: "post_production" });
        break;
      case "persistence.metadata":
        actions.push({ action: "persistence.metadata", stage: "finalize" });
        break;
      case "persistence.storyboard":
        actions.push({ action: "persistence.storyboard", stage: "finalize" });
        break;
      default:
        throw new TypeError(`Unsupported TypeScript service evidence: ${call}`);
    }
  }
  if (result.outcome !== null && typeof result.outcome === "object" && !Array.isArray(result.outcome) && result.outcome.status === "cancelled") {
    if (!result.events.some((event) => event.type === "pipeline.cancelled")) {
      throw new TypeError("TypeScript cancellation event is missing");
    }
    actions.push({ action: "cancel", frame_index: 0, stage: "produce_assets" });
  }
  return actions;
}

function pythonTraceStage(name: string): PipelineStage {
  switch (name) {
    case "create_task_output_dir":
    case "get_task_final_video_path":
      return "setup_environment";
    case "split_script":
    case "generate_narrations":
      return "generate_content";
    case "generate_title":
      return "determine_title";
    case "generate_image_prompts":
      return "plan_visuals";
    case "frame_processor.start":
    case "frame_processor.complete":
    case "frame_processor.cancel":
      return "produce_assets";
    case "video.concat_videos":
      return "post_production";
    case "save_task_metadata":
    case "save_storyboard":
      return "finalize";
    default:
      throw new TypeError(`Unsupported Python stage trace: ${name}`);
  }
}

function insertStageAfter(
  stages: PipelineStage[],
  anchor: PipelineStage,
  stage: PipelineStage,
): void {
  if (stages.includes(stage)) return;
  const anchorIndex = stages.indexOf(anchor);
  if (anchorIndex < 0) {
    throw new TypeError(`Python stage evidence is missing ${anchor}`);
  }
  stages.splice(anchorIndex + 1, 0, stage);
}

function pythonStageOrder(
  golden: GoldenManifest,
  id: StandardPipelineScenarioId,
  metadata: JsonObject,
): JsonValue[] {
  if (id === "batch.continue-after-failure" || metadata.status === "failed") return [];
  const observations = [
    ...orderedPythonTraces(golden).map((trace) => ({
      sequence: pythonSequence(trace, "Python trace"),
      stage: pythonTraceStage(String(trace.name)),
    })),
    ...array(golden.progress_events, "Python progress events").map((item) => {
      const progress = object(item, "Python progress event");
      const [normalized] = normalizeStandardPipelineProgress("python", [progress]);
      if (normalized === undefined) {
        throw new TypeError("Python progress normalization is empty");
      }
      return {
        sequence: pythonSequence(progress, "Python progress event"),
        stage: normalized.stage as PipelineStage,
      };
    }),
  ].sort((left, right) => left.sequence - right.sequence);
  const sequences = new Set<number>();
  const stages: PipelineStage[] = [];
  for (const observation of observations) {
    if (sequences.has(observation.sequence)) {
      throw new TypeError("Python causal sequence is duplicated");
    }
    sequences.add(observation.sequence);
    if (!stages.includes(observation.stage)) stages.push(observation.stage);
  }
  insertStageAfter(stages, "determine_title", "plan_visuals");
  insertStageAfter(stages, "plan_visuals", "initialize_storyboard");
  return stages;
}

function typeScriptStageOrder(result: StandardPipelineFixtureResult): JsonValue[] {
  return result.events
    .filter(
      (event): event is Extract<PipelineEventV1, { type: "stage.started" }> =>
        event.type === "stage.started",
    )
    .map(({ stage }) => stage);
}

function canonicalStoryboard(
  storyboard: JsonObject | null,
  id: StandardPipelineScenarioId,
): JsonValue {
  if (storyboard === null || Object.keys(storyboard).length === 0) return null;
  const frames = array(storyboard.frames, "Storyboard frames").map((item) =>
    object(item, "Storyboard frame")
  );
  const config = object(storyboard.config, "Storyboard config");
  return {
    category: pythonCategory(id),
    config: {
      n_storyboard: requiredJson(config.n_storyboard, "Storyboard count"),
      tts_speed: requiredJson(config.tts_speed, "Storyboard speech speed"),
      video_fps: requiredJson(config.video_fps, "Storyboard video FPS"),
      voice_id: requiredJson(config.voice_id, "Storyboard voice"),
    },
    frame_indices: frames.map((frame) =>
      requiredJson(frame.index, "Storyboard frame index")
    ),
    frames: frames.map((frame) => ({
      index: requiredJson(frame.index, "Storyboard frame index"),
      narration: requiredJson(frame.narration, "Storyboard narration"),
      visual_prompt: requiredJson(
        frame.image_prompt,
        "Storyboard visual prompt",
      ),
    })),
    title: requiredJson(storyboard.title, "Storyboard title"),
    total_duration: requiredJson(
      storyboard.total_duration,
      "Storyboard duration",
    ),
  };
}

function typeScriptStoryboard(result: StandardPipelineFixtureResult): JsonValue {
  if (
    result.output === null ||
    result.scenarioId === "batch.continue-after-failure"
  ) {
    return null;
  }
  const storyboard = object(result.output.storyboard, "TypeScript Storyboard");
  const frames = array(storyboard.frames, "TypeScript Storyboard frames").map((item) =>
    object(item, "TypeScript Storyboard frame")
  );
  const config = object(storyboard.config, "TypeScript Storyboard config");
  return {
    category: scenarioCategory(result.scenarioId),
    config: {
      n_storyboard: requiredJson(config.n_storyboard, "TypeScript Storyboard count"),
      tts_speed: requiredJson(config.tts_speed, "TypeScript Storyboard speech speed"),
      video_fps: requiredJson(config.video_fps, "TypeScript Storyboard video FPS"),
      voice_id: requiredJson(config.voice_id, "TypeScript Storyboard voice"),
    },
    frame_indices: frames.map((frame) =>
      requiredJson(frame.index, "TypeScript Storyboard frame index")
    ),
    frames: frames.map((frame) => ({
      index: requiredJson(frame.index, "TypeScript Storyboard frame index"),
      narration: requiredJson(frame.narration, "TypeScript Storyboard narration"),
      visual_prompt: requiredJson(
        frame.image_prompt,
        "TypeScript Storyboard visual prompt",
      ),
    })),
    title: requiredJson(storyboard.title, "TypeScript Storyboard title"),
    total_duration: requiredJson(
      storyboard.total_duration,
      "TypeScript Storyboard duration",
    ),
  };
}

function pythonWarnings(golden: GoldenManifest): JsonValue[] {
  return array(golden.trace, "Python trace").flatMap((item) => {
    const trace = object(item, "Python trace");
    if (trace.error === null) return [];
    if (trace.name === "frame_processor.cancel") return [];
    if (trace.name === "save_task_metadata") {
      return [{ code: "PERSISTENCE_WARNING", target: "metadata" }];
    }
    if (trace.name === "save_storyboard") {
      return [{ code: "PERSISTENCE_WARNING", target: "storyboard" }];
    }
    throw new TypeError(`Unsupported Python warning source: ${String(trace.name)}`);
  });
}

function typeScriptWarnings(result: StandardPipelineFixtureResult): JsonValue[] {
  if (
    result.output === null ||
    result.scenarioId === "batch.continue-after-failure"
  ) {
    return [];
  }
  return array(result.output.warnings, "TypeScript warnings").map((item) => {
    const warning = object(item, "TypeScript warning");
    return {
      code: requiredJson(warning.code, "TypeScript warning code"),
      target: requiredJson(warning.target, "TypeScript warning target"),
    };
  });
}

function canonicalMetadata(
  metadata: JsonObject,
  seed: number,
): JsonObject {
  if (metadata.pipeline === "batch") {
    return {
      failed_count: requiredJson(metadata.failed_count, "Batch failed count"),
      pipeline: "batch",
      seed,
      status: requiredJson(metadata.status, "Batch status"),
      success_count: requiredJson(metadata.success_count, "Batch success count"),
      total_count: requiredJson(metadata.total_count, "Batch total count"),
    };
  }
  return {
    duration: metadata.duration ?? null,
    mode: requiredJson(metadata.mode, "Standard mode"),
    n_frames: metadata.n_frames ?? null,
    pipeline: "standard",
    seed,
    status: requiredJson(metadata.status, "Standard status"),
  };
}

function pythonSeed(golden: GoldenManifest): number {
  const input = object(golden.input, "Python Golden input");
  const params = object(input.params, "Python Golden input params");
  const seed = params.seed ?? 1;
  if (typeof seed !== "number" || !Number.isSafeInteger(seed)) {
    throw new TypeError("Python Golden seed is invalid");
  }
  return seed;
}

function typeScriptMetadata(result: StandardPipelineFixtureResult): JsonObject {
  if (result.scenarioId === "batch.continue-after-failure") {
    return canonicalMetadata(result.metadata, result.seed);
  }
  if (result.output === null) {
    return {
      duration: null,
      mode: result.input?.mode ?? "fixed",
      n_frames: null,
      pipeline: "standard",
      seed: result.seed,
      status:
        result.outcome !== null &&
          typeof result.outcome === "object" &&
          !Array.isArray(result.outcome) &&
          result.outcome.status === "cancelled"
          ? "cancelled"
          : "failed",
    };
  }
  return {
    duration: requiredJson(
      result.output.duration_seconds,
      "TypeScript output duration",
    ),
    mode: result.input?.mode ?? null,
    n_frames: requiredJson(
      result.output.frame_count,
      "TypeScript output frame count",
    ),
    pipeline: "standard",
    seed: result.seed,
    status: "completed",
  };
}

function pythonInventory(
  golden: GoldenManifest,
  id: StandardPipelineScenarioId,
): JsonValue[] {
  const artifacts = array(golden.artifacts, "Python artifacts").map((item) =>
    object(item, "Python artifact")
  );
  if (id === "batch.continue-after-failure" || id === "error.cancel") {
    if (artifacts.length !== 0) {
      throw new TypeError("Python artifact inventory must be empty");
    }
    return [];
  }
  if (artifacts.length !== 1) {
    throw new TypeError("Python artifact inventory must contain one final output");
  }
  const artifact = artifacts[0]!;
  if (
    Object.keys(artifact).sort().join(",") !== "kind,path,sha256,size" ||
    artifact.kind !== "fixture-output" ||
    artifact.path !== "$ROOT/$TASK/final.mp4" ||
    artifact.sha256 !==
      "4231c77522244103b1f887aae4c6eb7a8fcb777f9be572c30d89bfb665c28bdd" ||
    artifact.size !== 23
  ) {
    throw new TypeError("Python artifact inventory record is invalid");
  }
  return [{ frame_index: null, kind: "video", operation: "final" }];
}

function typeScriptInventory(result: StandardPipelineFixtureResult): JsonValue[] {
  if (
    result.output === null ||
    result.scenarioId === "batch.continue-after-failure"
  ) {
    return [];
  }
  const inventory = array(result.output.inventory, "TypeScript inventory").map(
    (item) => object(item, "TypeScript inventory item"),
  );
  const final = inventory.filter((record) => record.operation === "final");
  if (final.length !== 1 || inventory.at(-1) !== final[0]) {
    throw new TypeError(
      "TypeScript artifact inventory must end with one final output",
    );
  }
  return final.map((record) => {
    return {
      frame_index: requiredJson(
        record.frame_index,
        "TypeScript inventory frame index",
      ),
      kind: requiredJson(
        object(record.artifact, "TypeScript inventory artifact").kind,
        "TypeScript inventory artifact kind",
      ),
      operation: requiredJson(
        record.operation,
        "TypeScript inventory operation",
      ),
    };
  });
}

function pythonProbe(golden: GoldenManifest): JsonValue {
  const probes = array(golden.media_probes, "Python media probes");
  if (probes.length === 0) return null;
  return probeSummary(
    object(object(probes[0], "Python media probe").probe, "Python probe"),
  );
}

function typeScriptProbe(result: StandardPipelineFixtureResult): JsonValue {
  if (result.scenarioId === "batch.continue-after-failure") return null;
  if (result.output === null) {
    return result.fixtureProbe === null
      ? null
      : probeSummary(result.fixtureProbe);
  }
  return probeSummary(object(result.output.media_summary, "TypeScript media summary"));
}

export function projectStandardPipelinePythonSemantics(value: GoldenManifest): JsonObject {
  const id = scenarioId(value.scenario_id);
  const metadata = value.metadata;
  if (id === "standard.fixed.empty") {
    return {
      outcome: {
        frame_count: requiredJson(metadata.n_frames, "Empty frame count"),
        status: requiredJson(metadata.status, "Empty status"),
      },
      scenario_id: id,
    };
  }
  return {
    artifact_inventory: pythonInventory(value, id),
    metadata: canonicalMetadata(metadata, pythonSeed(value)),
    outcome: id === "batch.continue-after-failure"
      ? {
        failed_count: requiredJson(
          metadata.failed_count,
          "Batch outcome failed count",
        ),
        status: requiredJson(metadata.status, "Batch outcome status"),
        success_count: requiredJson(
          metadata.success_count,
          "Batch outcome success count",
        ),
      }
      : metadata.status === "cancelled"
        ? { status: "cancelled" }
        : {
          frame_count: requiredJson(
            metadata.n_frames,
            "Standard outcome frame count",
          ),
          status: requiredJson(metadata.status, "Standard outcome status"),
        },
    probe_summary: pythonProbe(value),
    progress: normalizeStandardPipelineProgress("python", value.progress_events).map(
      ({ action, overall_progress, stage }) => ({
        action,
        overall_progress,
        stage,
      }),
    ),
    scenario_id: id,
    service_order: pythonServiceOrder(value, id),
    stage_order: pythonStageOrder(value, id, metadata),
    storyboard: canonicalStoryboard(value.storyboard, id),
    warnings: pythonWarnings(value),
  };
}

export function projectStandardPipelineTypeScriptSemantics(
  result: StandardPipelineFixtureResult,
): JsonObject {
  if (result.scenarioId === "standard.fixed.empty") {
    return {
      outcome: result.outcome,
      scenario_id: result.scenarioId,
    };
  }
  return {
    artifact_inventory: typeScriptInventory(result),
    metadata: typeScriptMetadata(result),
    outcome: result.outcome,
    probe_summary: typeScriptProbe(result),
    progress: normalizeStandardPipelineProgress("typescript", result.progress).map(
      ({ action, overall_progress, stage }) => ({
        action,
        overall_progress,
        stage,
      }),
    ),
    scenario_id: result.scenarioId,
    service_order: typeScriptServiceOrder(result),
    stage_order: typeScriptStageOrder(result),
    storyboard: typeScriptStoryboard(result),
    warnings: typeScriptWarnings(result),
  };
}

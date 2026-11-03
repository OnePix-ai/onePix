import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createBatchUseCase,
  createStandardInput,
  buildProductionPlan, canonicalCreationValue, productionPhaseDraftSchema,
  productionPhasePolicySchema, productionPhaseResultSchema, productionPhaseTargets,
  type ProductionPhaseDraft, type ProductionPhaseResult, type ProductionPlan,
  type StandardDraftInputV2,
} from "@onepix/application";
import {
  artifactRefSchema,
  videoCreationDocumentSchema, pipelineCheckpointSchema, pipelineStages,
  type VideoCreationDocumentV2, type PipelineCheckpointV1,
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
  PipelineRunner, pipelineProductionDraft, standardContextSchema,
  type FullPipelineCompositionRequest, type FullPipelineCompositionPublication,
  type FullPipelineMaterializeRequest, type FullPipelineMaterializedSource,
  type StandardCapabilityDescriptor,
  type StandardServices,
} from "@onepix/pipelines";
import { projectTaskActivity } from "@onepix/contracts";

// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { createStandardPipelineMemoryAudit, installStandardPipelineNetworkDenial as installSharedStandardPipelineNetworkDenial } from "../../scripts/quality/standard-pipeline/network-denial.mjs";

import {
  normalizeStandardPipelineProgress,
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

export interface TypeScriptProgressEvidence {
  readonly action: string;
  readonly consumed_stage_progress: readonly number[];
  readonly projected_progress: number;
  readonly source_type:
    | "pipeline.cancelled"
    | "pipeline.completed"
    | "stage.completed"
    | "stage.progress"
    | "stage.started";
  readonly stage: PipelineStage;
  readonly source_event_index: number;
  readonly source_sequence: number;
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
  readonly current: CurrentFixtureEvidence;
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
    ...(id.startsWith("template.") ? { authoring: {
      schema_version: 1 as const, narration: true,
      visual_kind: category === "static" ? "graphic" as const : category,
      output: { schema_version: 1 as const, ...scenarioCanvas(id),
        fps: { numerator: 30, denominator: 1 }, duration_frames: 150, duration_tolerance_frames: 0 },
    } } : {}),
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
  if (value === null || typeof value !== "object") throw Error("fixture_frame_identity_missing");
  const record = value as { parameters?: { frame_index?: unknown }; correlation_id?: unknown };
  const token = typeof record.correlation_id === "string"
    ? /^correlation_([0-9a-z]{24})(im|sp|vi)$/u.exec(record.correlation_id) : null;
  const index = token ? Number.parseInt(token[1]!, 36) : undefined;
  const parameter = record.parameters?.frame_index;
  if (index === undefined || !Number.isSafeInteger(index) || index < 0 ||
      parameter !== undefined && parameter !== index) throw Error("fixture_frame_identity_mismatch");
  return index;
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

// Current evidence is logical DTO/in-memory causality only, never native ownership.
const PHASE_ID = "shared_standard_controlled_phase";
const digest = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
function requireSame(a: unknown, b: unknown, label: string): void {
  if (!same(a, b)) throw Error(`fixture_${label}_mismatch`);
}
function detached<T>(value: T): T {
  const copy = structuredClone(value);
  const freeze = (item: unknown): void => {
    if (item !== null && typeof item === "object") {
      Object.values(item).forEach(freeze); Object.freeze(item);
    }
  };
  freeze(copy); return copy;
}
const logicalRef = (letter: string, value: unknown) => resourceRefSchema.parse({
  schema_version: 1, task_id: taskId, id: `res_${letter.repeat(26)}`, digest: digest(value),
});
export interface CurrentFixtureEvidence {
  canonical: ProductionPhaseDraft | null;
  prepared: ProductionPhaseResult | null;
  saved: PipelineCheckpointV1 | null;
  reconciled: PipelineCheckpointV1 | null;
  resolved_context: Record<string, unknown> | null;
  plan: ProductionPlan | null;
  checkpoint_context_digest: string | null;
  target_seal: Parameters<typeof buildProductionPlan>[0]["target_seal"] | null;
  checkpoint_log: Array<{ action: "save" | "load" | "remove"; digest: string | null; value: PipelineCheckpointV1 | null }>;
  order: string[];
  requests: Array<{ operation: string; request: unknown; result: unknown; signal_live: boolean }>;
  composition: FullPipelineCompositionRequest | null;
  publication: FullPipelineCompositionPublication | null;
  verification: Parameters<NonNullable<NonNullable<StandardServices["composition"]>["verifyPublication"]>>[0] | null;
  max_active_frames: number;
  active_frames: number[];
  frame_completion_order: number[];
  signal_associations: Array<{frame_index: number; operation: string; same_worker_signal: true; live: boolean}>;
  progress: TypeScriptProgressEvidence[];
}
function emptyCurrent(): CurrentFixtureEvidence {
  return { canonical: null, prepared: null, saved: null, reconciled: null,
    resolved_context: null, plan: null, checkpoint_context_digest: null, target_seal: null,
    checkpoint_log: [], order: [], requests: [], composition: null, publication: null,
    verification: null, max_active_frames: 0, active_frames: [], frame_completion_order: [], signal_associations: [], progress: [] };
}
function canonicalContext(raw: unknown): ProductionPhaseDraft {
  const { production_preparation: _prepared, production_plan: _plan,
    production_source_context: _source, ...original } = standardContextSchema.parse(raw);
  return productionPhaseDraftSchema.parse(pipelineProductionDraft("standard", standardContextSchema.parse(original)));
}
function logicalDraft(canonical: ProductionPhaseDraft): VideoCreationDocumentV2 {
  let start = 0;
  const artifacts = canonical.shots.map((shot, index) => {
    const hash = digest({ kind: "logical-placeholder", task_id: canonical.task_id, shot_id: shot.id });
    const kind = shot.visual_motion?.kind === "native_video" ? "video" : "image";
    return { id: `placeholder_${index}`, revision: 0, kind, digest: hash, dependencies: [],
      content: artifactRefSchema.parse({ schema_version: 1, task_id: canonical.task_id,
        id: `art_${String(index).padStart(26, "0")}`, kind, digest: hash }),
      placeholder: { schema_version: 1, kind: "storyboard", phase_id: PHASE_ID } };
  });
  return videoCreationDocumentSchema.parse({ schema_version: 2, work_kind: "video", id: `work_${canonical.task_id}`, revision: 0,
    brief: { title: canonical.title, objective: canonical.objective, language: "zh-CN", output: canonical.output }, artifacts,
    shots: canonical.shots.map((shot, index) => {
      const visual = { id: artifacts[index]!.id, revision: 0 };
      return { id: shot.id, intent: shot.text, caption: shot.text, ...(shot.narration ? { narration: shot.narration } : {}),
        duration_frames: shot.duration_frames, candidates: [visual], selected_visual: visual,
        visual_motion: shot.visual_motion ?? { kind: "still" }, locked: { visual: false, duration: false, caption: false } };
    }),
    timeline: { clips: canonical.shots.map((shot, index) => {
      const start_frame = start; start += shot.duration_frames;
      return { id: `clip_${index}`, shot_id: shot.id, artifact: { id: artifacts[index]!.id, revision: 0 },
        start_frame, duration_frames: shot.duration_frames, source_in_frame: shot.source_in_frame ?? 0 };
    }) }, audio_tracks: [], resource_bindings: [],
  });
}
export function assertStandardFixtureBarrier(evidence: CurrentFixtureEvidence, raw: unknown, reconciled = true): void {
  if (!evidence.canonical || !evidence.prepared || !evidence.saved) throw Error("fixture_saved_preparation_required");
  const saved = pipelineCheckpointSchema.parse(evidence.saved);
  if (saved.completed_stage !== "prepare_production" || saved.next_stage !== "produce_assets" ||
      saved.task_id !== taskId || saved.pipeline_id !== "standard" || saved.pipeline_version !== "1.0.0" ||
      !saved.original_request || saved.original_request.pipeline_id !== "standard" ||
      saved.original_request.pipeline_version !== "1.0.0" || saved.request_sha256 !== digest(saved.original_request)) {
    throw Error("fixture_original_checkpoint_identity_mismatch");
  }
  const acknowledged = evidence.checkpoint_log.find(row => row.action === "save" && row.digest === digest(saved));
  if (!acknowledged) throw Error("fixture_acknowledged_checkpoint_required");
  requireSame(acknowledged.value, saved, "acknowledged_checkpoint");
  const context = standardContextSchema.parse(raw);
  requireSame(context, saved.context, "saved_context");
  requireSame(saved.original_request.input, context.input, "original_request_input");
  requireSame(canonicalContext(context), evidence.canonical, "canonical_dependencies");
  const prepared = productionPhaseResultSchema.parse(context.production_preparation);
  requireSame(prepared, evidence.prepared, "original_preparation");
  if (prepared.phase_id !== PHASE_ID || prepared.status !== "unavailable" || prepared.request_digest !== digest(evidence.canonical) ||
      prepared.draft_ref.task_id !== taskId || prepared.assessment_ref.task_id !== taskId ||
      prepared.draft_ref.digest !== digest(prepared.draft)) throw Error("fixture_phase_identity_mismatch");
  requireSame(prepared.draft, logicalDraft(evidence.canonical), "original_logical_work");
  const policy = productionPhasePolicySchema.parse(context.input.production_phase);
  requireSame(evidence.target_seal, { schema_version: 1, selector: policy.automatic_repair.target_selector,
    request_digest: prepared.request_digest, policy_digest: digest(policy), draft_digest: digest(prepared.draft),
    targets: productionPhaseTargets(prepared.draft) }, "original_target_seal");
  if (reconciled) {
    if (!evidence.reconciled) throw Error("fixture_reconciled_preparation_required");
    requireSame(evidence.reconciled, saved, "reconciled_checkpoint");
  }
}
function currentProgressRecord(events: readonly PipelineEventV1[], stage: PipelineStage, action: string): TypeScriptProgressEvidence {
  const indices = events.flatMap((event, index) => "stage" in event && event.stage === stage &&
    (event.type === "stage.started" || event.type === "stage.progress") ? [index] : []);
  const index = indices.at(-1);
  if (index === undefined) throw Error("fixture_progress_source_missing");
  const source = events[index]!;
  if (source.type !== "stage.started" && source.type !== "stage.progress") throw Error("fixture_progress_source_invalid");
  const activity = projectTaskActivity(source);
  if (!activity) throw Error("fixture_main_projection_missing");
  return { action, stage, source_type: source.type, source_event_index: index, source_sequence: source.sequence,
    projected_progress: activity.progress, consumed_stage_progress: events.slice(0, index + 1).flatMap(event =>
      event.type === "stage.progress" && event.stage === stage ? [event.progress] : []) };
}
export function assertCurrentStandardProgress(records: readonly TypeScriptProgressEvidence[], events: readonly PipelineEventV1[], frameCount: number): void {
  for (const row of records) {
    if (!/^frame\.[0-9]+\.(start|complete)$|^compose_final$/u.test(row.action) ||
        !["produce_assets", "post_production"].includes(row.stage)) throw Error("Unsupported current action/source");
    const event = events[row.source_event_index];
    if (!event || event.sequence !== row.source_sequence || event.type !== row.source_type ||
        !("stage" in event) || event.stage !== row.stage || !["stage.started", "stage.progress"].includes(event.type)) {
      throw Error("Unsupported current action/source");
    }
    const slice = events.slice(0, row.source_event_index + 1).flatMap(source =>
      source.type === "stage.progress" && source.stage === row.stage ? [source.progress] : []);
    if (slice.some((value, i) => i > 0 && value <= slice[i - 1]!) || !same(slice, row.consumed_stage_progress)) {
      throw Error("Current source slice must be monotone and cumulative");
    }
    const last = event.type === "stage.progress" ? event.progress : 0;
    const expected = Math.min(.99, (pipelineStages.indexOf(row.stage as typeof pipelineStages[number]) + last) / 9);
    if (row.projected_progress !== expected) throw Error("Current Main projection mismatch");
    if (row.action.endsWith(".complete") && (event.type !== "stage.progress" ||
        row.stage !== "produce_assets" || slice.length === 0 ||
        !Number.isInteger(slice.length / 2) || frameCount !== 2 || ![.5, 1].includes(last))) {
      throw Error("Current frame completion source mismatch");
    }
  }
}

export function validateCurrentComposition(evidence: CurrentFixtureEvidence, request: FullPipelineCompositionRequest): void {
  if (!evidence.resolved_context || !evidence.plan || !evidence.canonical || !evidence.prepared) throw Error("fixture_original_plan_required");
  assertStandardFixtureBarrier(evidence, evidence.resolved_context);
  if (request.task_id !== taskId || request.pipeline_id !== "standard" || request.phase !== undefined || request.feedback_derivation !== undefined) throw Error("fixture_compose_identity_mismatch");
  const context = standardContextSchema.parse(request.context), canonical = evidence.canonical;
  requireSame(context.production_source_context, evidence.saved!.context, "composition_original_context");
  requireSame(context.production_plan, evidence.plan, "composition_original_plan");
  requireSame(context.production_preparation, evidence.prepared, "composition_original_preparation");
  requireSame(context.input, evidence.saved!.original_request!.input, "composition_original_input");
  requireSame(context.narrations, canonical.shots.map(shot => shot.text), "composition_narrations");
  requireSame(context.visual_prompts, canonical.shots.map(shot => shot.visual_prompt ?? null), "composition_prompts");
  const doc = videoCreationDocumentSchema.parse(request.document), before = evidence.prepared.draft;
  requireSame(doc.brief, before.brief, "composition_brief");
  if (doc.id !== before.id || doc.revision !== before.revision + 1 || doc.shots.length !== canonical.shots.length ||
      doc.timeline.clips.length !== canonical.shots.length || context.task_id !== taskId || context.title !== canonical.title) throw Error("fixture_composition_work_identity_mismatch");
  requireSame(doc.resource_bindings, before.resource_bindings, "composition_resource_pins");
  requireSame(evidence.plan.document, before, "sealed_prepared_document");
  requireSame(evidence.plan.work, {id: before.id, revision: before.revision, digest: digest(before)}, "sealed_work");
  if (evidence.plan.checkpoint_digest !== digest(evidence.resolved_context) || evidence.checkpoint_context_digest !== digest(evidence.saved)) throw Error("fixture_distinct_checkpoint_context_digest_mismatch");
  requireSame(doc.artifacts.slice(0, before.artifacts.length), before.artifacts, "composition_placeholder_provenance");
  const expectedInventory: typeof context.inventory = [];
  const generated = evidence.requests.filter(row => ["speech.publish", "workflow.collect", "graphic.publish"].includes(row.operation));
  const artifactByContent = (content: unknown) => {
    const items = doc.artifacts.filter(item => same(item.content, content));
    const [item] = items;
    if (items.length !== 1 || !item || ("placeholder" in item && item.placeholder) || item.dependencies.length) throw Error("fixture_selected_publication_join_mismatch");
    return item;
  };
  let start = 0;
  const narrationClips: VideoCreationDocumentV2["audio_tracks"][number]["clips"] = [];
  for (const [index, original] of canonical.shots.entries()) {
    const source = generated.filter(row => frameIndexFromRecord(row) === index);
    const speech = source.find(row => row.operation === "speech.publish");
    const visual = source.find(row => row.operation !== "speech.publish");
    if (!speech || !visual || source.length !== 2) throw Error("fixture_exact_frame_publications_required");
    const speechResult = speech.result as Awaited<ReturnType<StandardServices["assets"]["synthesizeSpeech"]>>;
    const visualResult = visual.result as Awaited<ReturnType<StandardServices["assets"]["collectWorkflow"]>>;
    const selected = artifactByContent(visualResult.artifact), narration = artifactByContent(speechResult.artifact);
    requireSame({id: selected.id, revision: selected.revision}, {id: `${PHASE_ID}_final_visual_${index}`, revision: 0}, "selected_work_ref");
    requireSame({id: narration.id, revision: narration.revision}, {id: `${PHASE_ID}_final_narration_${index}`, revision: 0}, "narration_work_ref");
    const ref = { id: selected.id, revision: selected.revision }, speechRef = { id: narration.id, revision: narration.revision };
    requireSame(selected.digest, visualResult.artifact.digest, "selected_visual_digest");
    requireSame(doc.shots[index]!.visual_motion, { kind: visualResult.artifact.kind === "video" ? "native_video" : "still" }, "visual_motion");
    requireSame(narration.digest, speechResult.artifact.digest, "narration_digest");
    const shot = doc.shots[index]!;
    requireSame({ id: shot.id, intent: shot.intent, caption: shot.caption, narration: shot.narration, duration_frames: shot.duration_frames,
      candidates: shot.candidates, selected_visual: shot.selected_visual, locked: shot.locked },
      { id: original.id, intent: original.text, caption: original.text, narration: original.narration,
        duration_frames: original.duration_frames, candidates: [...before.shots[index]!.candidates, ref], selected_visual: ref, locked: before.shots[index]!.locked }, "composition_shot");
    requireSame(doc.timeline.clips[index], { id: `clip_${index}`, shot_id: original.id, artifact: ref,
      start_frame: start, duration_frames: original.duration_frames, source_in_frame: original.source_in_frame ?? 0 }, "composition_timeline");
    narrationClips.push({ id: `narration_clip_${index}`, artifact: speechRef, start_frame: start,
      duration_frames: (index + 1) * 30, source_in_frame: 0, gain: 1,
      narration_binding: { schema_version: 1, shot_id: original.id, parts: [original.text] } });
    expectedInventory.push({ artifact: speechResult.artifact, frame_index: index, operation: "speech", path: speechResult.path,
      size_bytes: speechResult.size, probe: speechResult.probe });
    expectedInventory.push({ artifact: visualResult.artifact, frame_index: index,
      operation: visual.operation === "graphic.publish" ? "composed" : "visual", path: visualResult.path, size_bytes: visualResult.size,
      ...(visualResult.probe ? { probe: visualResult.probe } : {}) });
    start += original.duration_frames;
  }
  const tracks: VideoCreationDocumentV2["audio_tracks"] = [{ id: "narration", role: "narration", locked: true, clips: narrationClips }];
  const musicCalls = evidence.requests.filter(row => row.operation === "music.materialize"), bgm = context.input.bgm;
  if (bgm.mode === "none") { if (musicCalls.length) throw Error("fixture_unselected_music"); }
  else {
    if (musicCalls.length !== 1) throw Error("fixture_original_music_required");
    const music = musicCalls[0]!.result as FullPipelineMaterializedSource;
    const selected = artifactByContent(music.artifact), ref = { id: selected.id, revision: selected.revision };
    requireSame(ref, {id: `${PHASE_ID}_final_music`, revision: 0}, "music_work_ref");
    const clips: VideoCreationDocumentV2["audio_tracks"][number]["clips"] = [];
    for (let position = 0; position < canonical.output.duration_frames; position += 60) {
      clips.push({ id: `music_${clips.length}`, artifact: ref, start_frame: position,
        duration_frames: Math.min(60, canonical.output.duration_frames - position), source_in_frame: 0, gain: bgm.volume });
      if (bgm.mode === "truncate") break;
    }
    tracks.push({ id: "music", role: "music", locked: true, clips });
    expectedInventory.push({ artifact: music.artifact, frame_index: null, operation: "music", path: music.path,
      size_bytes: music.size, probe: music.probe!, source_receipt: music.source_receipt });
  }
  requireSame(context.inventory, expectedInventory, "composition_full_inventory");
  requireSame(doc.audio_tracks, tracks, "composition_audio_tracks");
  if (doc.artifacts.length !== before.artifacts.length + generated.length + musicCalls.length ||
      doc.audio_tracks.some(track => track.role === "effect")) throw Error("fixture_phantom_source_or_effect");
  requireSame(context.progress, { completed_work: generated.length + musicCalls.length, total_work: generated.length + musicCalls.length }, "composition_units");
  if (!context.storyboard || context.storyboard.total_duration !== start / 30 || context.storyboard.title !== canonical.title) throw Error("fixture_storyboard_clock_mismatch");
}
function frameIndexFromRecord(row: CurrentFixtureEvidence["requests"][number]): number {
  if (row.operation === "graphic.publish") return (row.request as {frame_index: number}).frame_index;
  if (row.operation === "workflow.collect") return frameIndex((row.request as {request: unknown}).request);
  return frameIndex(row.request);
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
    current: emptyCurrent(),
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
      current: emptyCurrent(),
    };
  }

  const category = scenarioCategory(id);
  const canvas = scenarioCanvas(id);
  const events: PipelineEventV1[] = [];
  const serviceCalls: string[] = [];
  const serviceProgress: ServiceProgressEvidence[] = [];
  const current = emptyCurrent();
  const controller = new AbortController();
  let metadata: JsonObject = {};
  let retained: PipelineCheckpointV1 | undefined;
  let releaseFrameOne!: () => void;
  const frameOneCompleted = new Promise<void>(resolve => { releaseFrameOne = resolve; });
  let pendingVisual: number | undefined;
  const active = new Set<number>();
  const frameSignals = new Map<number, AbortSignal>();
  const frameSignal = (index: number, operation: string, signal: AbortSignal) => {
    signal.throwIfAborted();
    if (frameSignals.get(index) !== signal) throw Error("fixture_actual_worker_signal_mismatch");
    current.signal_associations.push({frame_index: index, operation, same_worker_signal: true, live: !signal.aborted});
  };
  const workflow = new Map<string, Parameters<StandardServices["assets"]["submitWorkflow"]>[0]>();
  const record = (operation: string, request: unknown, result: unknown, signal: AbortSignal) => {
    current.requests.push(detached({ operation, request, result, signal_live: !signal.aborted }));
    current.order.push(operation); serviceCalls.push(operation);
  };
  const ready = (signal: AbortSignal) => {
    signal.throwIfAborted();
    if (!current.resolved_context || !current.plan) throw Error("fixture_effect_before_resolution");
    assertStandardFixtureBarrier(current, current.resolved_context);
  };
  const planned = () => {
    if (!current.canonical) throw Error("fixture_canonical_required");
    return current.canonical;
  };
  const awaitFrameOne = (signal: AbortSignal) => new Promise<void>((resolve, reject) => {
    const abort = () => { signal.removeEventListener("abort", abort); reject(signal.reason); };
    if (signal.aborted) { reject(signal.reason); return; }
    signal.addEventListener("abort", abort, { once: true });
    frameOneCompleted.then(() => { signal.removeEventListener("abort", abort); resolve(); }, reject);
  });
  const observe = (call: string, stage: ServiceProgressEvidence["stage"]) => {
    serviceCalls.push(call); current.order.push(call);
    serviceProgress.push({ call, stage, progressEventsSeen: events.filter(event => event.type === "stage.progress" && event.stage === stage).length });
    current.progress.push(currentProgressRecord(events, stage, call.replace(/^frame\.(start|complete):(\d+)$/u, "frame.$2.$1")));
  };
  const unexpected = async (): Promise<never> => { throw Error("fixture_obsolete_port_invoked"); };
  const visualPublication = (index: number, kind: "image" | "video") => {
    const out = planned().output;
    return { artifact: artifact(20 + index, kind), path: `frames/${index}/visual.${kind === "video" ? "mp4" : "png"}`,
      size: 200 + index, ...(kind === "video" ? { probe: videoProbe(planned().shots[index]!.duration_frames * out.fps.denominator / out.fps.numerator, out) } : {}) };
  };
  const validateVisual = (request: Parameters<StandardServices["assets"]["submitWorkflow"]>[0]) => {
    const index = frameIndex(request), canonical = planned(), context = standardContextSchema.parse(current.resolved_context);
    const kind = context.input.authoring!.shots?.[index]?.visual_kind ?? context.input.authoring!.visual_kind;
    const selection = "mode" in context.input.visual ? null : {
      model_id: context.input.visual.model_id, profile_id: context.input.visual.profile_id,
      provider_id: context.input.visual.provider_id, ...("workflow_id" in context.input.visual ? {workflow_id: context.input.visual.workflow_id} : {}),
    };
    requireSame(request, { artifacts: [], correlation_id: `correlation_${index.toString(36).padStart(24, "0")}${kind === "video" ? "vi" : "im"}`,
      parameters: { frame_index: index, height: canonical.output.height, operation: kind,
        prompt: canonical.shots[index]!.visual_prompt, width: canonical.output.width }, resources: [], selection, task_id: taskId }, "workflow_request");
    return { index, kind: kind === "video" ? "video" as const : "image" as const };
  };
  const services: StandardServices = {
    productionPhase: {
      async prepare(raw, signal) {
        signal.throwIfAborted();
        const canonical = productionPhaseDraftSchema.parse(raw);
        if (canonical.task_id !== taskId || canonical.pipeline_id !== "standard" || canonical.shots.some(shot => shot.source)) throw Error("fixture_canonical_identity_mismatch");
        requireSame(canonical, canonicalContext(canonical.context), "canonical_context");
        const draft = logicalDraft(canonical);
        const prepared = productionPhaseResultSchema.parse({ schema_version: 1, phase_id: PHASE_ID,
          request_digest: digest(canonical), status: "unavailable", reason: "Controlled logical fixture; no native proxy or media effects",
          draft, draft_ref: logicalRef("d", draft), assessment_ref: logicalRef("a", { status: "unavailable" }),
          ...(canonical.narration_requested ? { missing_audio: "Logical preparation precedes controlled speech publication" } : {}) });
        const policy = productionPhasePolicySchema.parse(standardContextSchema.parse(canonical.context).input.production_phase);
        current.canonical = detached(canonical); current.prepared = detached(prepared);
        current.target_seal = detached({ schema_version: 1, selector: policy.automatic_repair.target_selector,
          request_digest: prepared.request_digest, policy_digest: digest(policy), draft_digest: digest(draft), targets: productionPhaseTargets(draft) });
        current.order.push("phase.prepare"); signal.throwIfAborted(); return detached(prepared);
      },
      async reconcile(checkpoint, signal) {
        signal.throwIfAborted();
        if (!retained) throw Error("fixture_saved_preparation_required");
        requireSame(checkpoint, retained, "retained_checkpoint");
        assertStandardFixtureBarrier(current, checkpoint.context, false);
        current.reconciled = detached(checkpoint); current.order.push("phase.reconcile");
        signal.throwIfAborted(); return undefined;
      },
      async resolveProduction(request, signal) {
        signal.throwIfAborted();
        if (request.task_id !== taskId || request.pipeline_id !== "standard") throw Error("fixture_resolution_identity_mismatch");
        assertStandardFixtureBarrier(current, request.context);
        const context = standardContextSchema.parse(request.context), canonical = planned(), prepared = current.prepared!;
        const policy = productionPhasePolicySchema.parse(context.input.production_phase);
        const plan = buildProductionPlan({ phase_id: prepared.phase_id, request_digest: prepared.request_digest,
          // Current buildProductionPlan consumes context digest; checkpoint digest is separately retained below.
          checkpoint_digest: digest(context), canonical, prepared: prepared.draft, current: prepared.draft, policy,
          target_seal: current.target_seal!, parent_allowance_digest: digest({ kind: "controlled-logical-allowance", native_authority: false }),
          feedback_event_ids: [] }, digest);
        current.checkpoint_context_digest = digest(current.saved);
        current.resolved_context = detached(request.context); current.plan = detached(plan); current.order.push("phase.resolve");
        signal.throwIfAborted(); return detached(plan);
      },
    },
    assets: {
      async cancelWorkflow(request, signal) { record("workflow.cancel", request, null, signal); },
      async collectWorkflow(request, signal) {
        ready(signal); const { index, kind } = validateVisual(request.request); frameSignal(index, "workflow.collect", signal);
        const submitted = workflow.get(request.external_task_ref);
        if (!submitted) throw Error("fixture_workflow_original_reference_missing");
        requireSame(submitted, request.request, "workflow_submission_join");
        const expected = `fixture.${index}.${kind}`;
        if (request.external_task_ref !== expected || !current.checkpoint_log.some(row => row.action === "save" &&
          row.value?.external_task_refs[`frame.${index}.${kind}`] === expected)) throw Error("fixture_workflow_checkpoint_reference_missing");
        const published = { ...visualPublication(index, kind), probe: kind === "video" ? visualPublication(index, kind).probe! : null };
        record("workflow.collect", request, published, signal);
        if (pendingVisual !== undefined) throw Error("fixture_visual_progress_association_overlap");
        pendingVisual = index;
        return published;
      },
      generateImage: unexpected, generateVideo: unexpected, publishStatic: unexpected, render: unexpected,
      async publishGraphic(request, signal) {
        ready(signal);
        if (!Number.isSafeInteger(request.frame_index) || request.frame_index < 0 || request.frame_index >= planned().shots.length ||
            standardContextSchema.parse(current.resolved_context).input.authoring?.visual_kind !== "graphic") throw Error("fixture_graphic_target_mismatch");
        frameSignal(request.frame_index, "graphic.publish", signal);
        requireSame(request, { task_id: taskId, frame_index: request.frame_index,
          width: planned().output.width, height: planned().output.height }, "graphic_request");
        const published = { artifact: artifact(30 + request.frame_index, "image"), path: `frames/${request.frame_index}/composed.png`, size: 300 + request.frame_index };
        record("graphic.publish", request, published, signal);
        if (pendingVisual !== undefined) throw Error("fixture_visual_progress_association_overlap");
        pendingVisual = request.frame_index; return published;
      },
      async submitWorkflow(request, signal) {
        ready(signal); const { index, kind } = validateVisual(request); frameSignal(index, "workflow.submit", signal);
        const submitted = { adapter: { id: request.selection.provider_id, version: "1.0.0" }, external_task_ref: `fixture.${index}.${kind}`,
          schema_version: 1 as const, submitted_at: now };
        workflow.set(submitted.external_task_ref, detached(request)); record("workflow.submit", request, submitted, signal); return submitted;
      },
      async synthesizeSpeech(request, signal) {
        ready(signal); const index = frameIndex(request), context = standardContextSchema.parse(current.resolved_context);
        if (!context.input.speech) throw Error("fixture_unselected_speech");
        requireSame(request, { budget: { max_duration_seconds: 3600, max_text_characters: 20000 },
          correlation_id: `correlation_${index.toString(36).padStart(24, "0")}sp`, format: "wav", speed: context.input.speech.speed,
          task_id: taskId, text: planned().shots[index]!.text, voice: context.input.speech.voice_id,
          selection: context.input.speech.selection }, "speech_request");
        frameSignals.set(index, signal); frameSignal(index, "speech.start", signal);
        active.add(index); current.max_active_frames = Math.max(current.max_active_frames, active.size);
        observe(`frame.start:${index}`, "produce_assets");
        if (id === "standard.runninghub.concurrent" && index === 0) await awaitFrameOne(signal);
        signal.throwIfAborted();
        const published = { artifact: artifact(10 + index, "audio"), path: `frames/${index}/speech.wav`, probe: audioProbe(index + 1), size: 100 + index };
        record("speech.publish", request, published, signal); return published;
      },
    },
    composition: {
      async materialize(request: FullPipelineMaterializeRequest, signal): Promise<FullPipelineMaterializedSource> {
        ready(signal); const context = standardContextSchema.parse(current.resolved_context), music = context.input.bgm;
        if (music.mode === "none" || !music.music) throw Error("fixture_unselected_music");
        requireSame(request, { task_id: taskId, pipeline_id: "standard", context: current.resolved_context,
          kind: "audio", source: { kind: "task-resource", ref: music.music }, production_plan: current.plan }, "music_materialize_request");
        const result: FullPipelineMaterializedSource = { artifact: artifact(60, "audio"), path: "music/selected.wav", size: 600,
          probe: audioProbe(2), source_receipt: logicalRef("m", { task_id: taskId, source: music.music, artifact: artifact(60, "audio") }) };
        record("music.materialize", request, result, signal); return result;
      },
      async compose(request: FullPipelineCompositionRequest, signal): Promise<FullPipelineCompositionPublication> {
        ready(signal);
        validateCurrentComposition(current, request);
        observe("compose_final", "post_production");
        current.composition = detached(request);
        const out = request.document.brief.output;
        const result: FullPipelineCompositionPublication = { artifact: artifact(90, "video"), path: `media/${artifact(90, "video").id}.mp4`, size: 1200,
          probe: videoProbe(out.duration_frames * out.fps.denominator / out.fps.numerator, out, 2),
          owner_id: "controlled_logical_owner_not_native", receipt_ref: logicalRef("r", { task_id: taskId, document: request.document, artifact: artifact(90, "video") }),
          work_ref: logicalRef("w", request.document) };
        current.publication = detached(result); record("composition.compose", request, result, signal); return result;
      },
      async verifyPublication(request, signal) {
        ready(signal);
        if (!current.composition || !current.publication) throw Error("fixture_original_publication_required");
        requireSame(request, { task_id: taskId, pipeline_id: "standard", document: current.composition.document, publication: current.publication }, "publication_verification");
        current.verification = detached(request); record("composition.verify", request, null, signal);
      },
    },
    capabilities: { resolve: async request => descriptor(request, id) },
    clock: { now: () => new Date(now) },
    content: {
      async narrations(request, signal) { signal.throwIfAborted(); serviceCalls.push("generate_narrations"); return Array.from({length: request.n_scenes}, () => "Fixture generated narration"); },
      async title(_request, signal) { signal.throwIfAborted(); serviceCalls.push("generate_title"); return "Fixture title"; },
      async visualPrompts({ narrations }, signal) { signal.throwIfAborted(); serviceCalls.push("visual_prompts"); return narrations.map((_item, index) => `Fixture visual ${index + 1}`); },
    },
    media: { concat: unexpected, mixBgm: unexpected, segment: unexpected, probe: unexpected },
    persistence: {
      async saveMetadata(owner, value, signal) { signal.throwIfAborted(); if (owner !== taskId) throw Error("fixture_persistence_owner_mismatch");
        serviceCalls.push("persistence.metadata"); metadata = detached(value) as unknown as JsonObject; record("persistence.metadata.saved", {owner, value}, null, signal); },
      async saveStoryboard(owner, value, signal) { signal.throwIfAborted(); if (owner !== taskId) throw Error("fixture_persistence_owner_mismatch");
        serviceCalls.push("persistence.storyboard"); record("persistence.storyboard.attempt", {owner, value}, null, signal);
        if (id === "standard.persistence-warning") { current.order.push("persistence.storyboard.failed"); throw Error("fixture persistence failure"); }
        current.order.push("persistence.storyboard.saved"); },
    },
    templates: { async describe() { return { bundle: template, canvas, category, compatible_resource_fields: [], default_parameters: {},
      frame_template: `template.${category}.${id.replaceAll(".", "_")}`, media_workflow: category === "static" ? null : `workflow.${category}.fixture`, visual_prompt_prefix: "" }; } },
    workspace: { async prepare() { serviceCalls.push("workspace"); } },
  };
  const runner = new PipelineRunner({
    checkpointStore: {
      async load(owner) { if (owner !== taskId) throw Error("fixture_checkpoint_owner_mismatch");
        current.checkpoint_log.push({ action: "load", digest: retained ? digest(retained) : null, value: retained ?? null });
        return retained ? detached(retained) : undefined; },
      async remove(owner) { if (owner !== taskId) throw Error("fixture_checkpoint_owner_mismatch");
        current.checkpoint_log.push({ action: "remove", digest: retained ? digest(retained) : null, value: retained ?? null }); retained = undefined; },
      async save(raw) {
        const checkpoint = pipelineCheckpointSchema.parse(raw);
        if (checkpoint.task_id !== taskId || checkpoint.pipeline_id !== "standard" || !checkpoint.original_request || checkpoint.request_sha256 !== digest(checkpoint.original_request)) throw Error("fixture_checkpoint_identity_mismatch");
        retained = detached(checkpoint);
        current.checkpoint_log.push(detached({ action: "save" as const, digest: digest(retained), value: retained }));
        if (checkpoint.completed_stage === "prepare_production" && checkpoint.next_stage === "produce_assets") {
          // External-reference publications may share the stage pair; retain the original acknowledged barrier separately.
          if (!current.saved) { current.saved = detached(checkpoint); current.order.push("checkpoint.prepare.saved"); }
        }
      },
    },
    clock: services.clock,
    pipelineEventSink: { async emit(event) {
      events.push(detached(event));
      if (event.type === "stage.progress" && event.stage === "produce_assets" && pendingVisual !== undefined) {
        const index = pendingVisual; pendingVisual = undefined;
        const units = planned().shots.length * 2 + Number(standardContextSchema.parse(current.resolved_context).input.bgm.mode !== "none");
        const expected = (current.frame_completion_order.length + 1) * 2 / units;
        if (event.progress !== expected || !active.has(index)) throw Error("fixture_frame_completion_progress_mismatch");
        const worker = frameSignals.get(index);
        if (!worker) throw Error("fixture_actual_worker_signal_missing");
        frameSignal(index, "frame.complete.progress", worker);
        observe(`frame.complete:${index}`, "produce_assets"); current.frame_completion_order.push(index); active.delete(index);
        if (id === "standard.runninghub.concurrent" && index === 1) releaseFrameOne();
      }
      if (id === "error.cancel" && event.type === "stage.started" && event.stage === "produce_assets") {
        controller.abort(new DOMException("Standard pipeline cancellation fixture", "AbortError"));
      }
    } },
    requestHasher: { hash: async request => digest(request) }, sleeper: { sleep: async () => undefined }, traceSink: { emit: async () => undefined },
  });
  let output: JsonObject | null = null;
  let outcome: JsonValue;
  try {
    const result = await runner.run({ definition: createStandardDefinition(), input, services, signal: controller.signal, taskId });
    if (result.status !== "completed") throw Error("Fixture requires a completed pipeline");
    output = result.output as JsonObject; outcome = { frame_count: Number(output.frame_count), status: result.status };
  } catch (error) {
    if (id !== "error.cancel" || error === null || typeof error !== "object" || !("code" in error) || error.code !== "TASK_CANCELLED") throw error;
    outcome = { code: "TASK_CANCELLED", status: "cancelled" }; metadata = { mode: input.mode, pipeline: "standard", status: "cancelled" };
  }
  current.active_frames = [...active];
  const activities = events.map(projectTaskActivity).filter((activity): activity is NonNullable<typeof activity> => activity !== undefined);
  return { activities, events, fixtureProbe: null, input: draft, metadata, outcome, output,
    progress: current.progress, scenarioId: id, seed: 1, serviceCalls, serviceProgress, current };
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
  return [...result.serviceCalls];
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
  if (result.output === null || result.scenarioId === "batch.continue-after-failure") return [];
  return array(result.output.inventory, "Current full inventory");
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
    progress: result.progress as unknown as JsonValue[],
    current: result.current as unknown as JsonObject,
    scenario_id: result.scenarioId,
    service_order: typeScriptServiceOrder(result),
    stage_order: typeScriptStageOrder(result),
    storyboard: typeScriptStoryboard(result),
    warnings: typeScriptWarnings(result),
  };
}

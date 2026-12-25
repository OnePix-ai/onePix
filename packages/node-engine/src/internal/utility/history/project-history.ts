import {
  canonicalCreationValue,
  frameCutInputSchema,
  frameCutPlan,
  styleLocalEffectsReportSchema,summarizeStyleExecution,actionTransferInputSchema,
  assetBasedInputSchema,
  digitalHumanInputSchema,
  imageToVideoInputSchema,
  isHappyWanSelection,
  seriesProductionInputSchema,
  standardInputSchema,
} from "@onepix/application";
import {
  historyFactSchema,
  historyTaskSummarySchema,
  historyUtilityDetailSchema,
  historyUtilityErrorSchema,
  normalizedRendererTextSchema,
  type CloudTaskSummaryV1,
  type HistoryFactV1,
  type HistoryMediaDescriptorV1,
  type HistoryTaskSummaryV1,
  type HistoryUtilityDetailV1,
  type HistoryUtilityErrorV1,
  type TaskResourceUsageV1,
} from "@onepix/contracts";
import {
  previewMediaExtensions,
  onePixErrorCodeSchema,
  videoTypeFromPath,
  type ArtifactRecord,
  type Storyboard,
  type TaskEventRecordV1,
  type TaskRunV1,
  type ProjectId,
} from "@onepix/domain";
import {
  actionTransferOutputSchema,
  assetBasedOutputSchema,
  digitalHumanOutputSchema,
  imageToVideoOutputSchema,
  standardOutputSchema,
} from "@onepix/pipelines";
import { shortDramaPipelineOutputSchema } from "@onepix/pipelines/composition-sources";
import {
  compositionCompletionOutput,
  frameCutOutputSchema,
  creationCompositionInputSchema,
  creationCompositionOutputSchema,
  type CreationCompositionPipelineOutput,
} from "@onepix/pipelines/creation-composition";
import { compositionEvidenceSchema, normalizedProbeSchema } from "@onepix/media";
import { readDirectMediaSafeFailure } from "../provider/direct-media-observations.js";
import type { HistoryStoredBundle } from "@onepix/persistence";

import { isStoppedCompositionRun } from "../composition/pipeline.js";
import { projectTaskCreationPreset } from "./task-creation-preset.js";

const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled", "interrupted"]);
const PIPELINE_TITLES: Readonly<Record<string, string>> = Object.freeze({
  "action-transfer": "Action Transfer",
  "asset-based": "Asset-based Video",
  "digital-human": "Digital Human",
  "creation.compose": "Edited Video",
  "image-to-video": "Image to Video",
  "short-drama": "Short Drama",
  standard: "Standard Video",
});
const PERSISTENCE_WARNING = "Some task history could not be saved";

interface KnownOutputFacts {
  readonly duration_seconds: number | null;
  readonly final_path?: string | undefined;
  readonly final_artifact?: ArtifactRecord | undefined;
  readonly match_published_video?: true;
  readonly last_frame_artifact?: ArtifactRecord | undefined;
  readonly stage_preview?: true;
  readonly frame_count: number | null;
  readonly persistence_warning: boolean;
}

interface ProjectionCore {
  readonly facts: readonly HistoryFactV1[];
  readonly title: string;
}

export interface HistoryProjectionContext {
  readonly display_title?: string;
  readonly project_available?: boolean;
  readonly project_id?: ProjectId;
  readonly resource_usage?: TaskResourceUsageV1;
  readonly series_supplement_available?: true;
  readonly workspace_available?: boolean;
}

/** Completed stages follow checkpoint persistence. The native resume action still verifies original authority and checkpoint. */
function hasFailedSeriesCheckpoint(bundle:HistoryStoredBundle):boolean {
  const {run,metadata}=bundle;
  if(run.status!=="failed"||run.pipeline_id!=="series-production"||run.origin?.kind!=="creation"||!metadata||metadata.task_id!==run.task_id||metadata.created_at!==run.created_at||!seriesProductionInputSchema.safeParse(metadata.input).success)return false;
  let matchingPipeline=false,checkpoint=false;
  for(const record of bundle.events){
    if(record.kind!=="pipeline"||record.task_id!==run.task_id)continue;
    const event=record.event;
    if(event.type==="pipeline.started"||event.type==="pipeline.resumed"){
      matchingPipeline=event.pipeline_id===run.pipeline_id&&event.pipeline_version===run.pipeline_version;
      if(!matchingPipeline)checkpoint=false;
    }else if(matchingPipeline&&event.type==="stage.completed"&&event.stage==="resolve_series")checkpoint=true;
  }
  return checkpoint;
}

type CompositionHistory = Pick<HistoryStoredBundle, "run" | "metadata" | "events" | "artifacts">;

function capturedComposition(bundle: CompositionHistory): CreationCompositionPipelineOutput | undefined {
  const { run, metadata } = bundle;
  if (!metadata || metadata.status !== "completed" || metadata.task_id !== run.task_id ||
      metadata.created_at !== run.created_at || !creationCompositionInputSchema.safeParse(metadata.input).success) return;
  const result = creationCompositionOutputSchema.safeParse(metadata.result);
  if (result.success && result.data.task_id === run.task_id && result.data.pipeline.version === run.pipeline_version) return result.data;
}

function compositionArtifact(bundle: CompositionHistory, output: CreationCompositionPipelineOutput): ArtifactRecord | undefined {
  const final = output.final_video;
  return bundle.artifacts.find(candidate => candidate.task_id === final.task_id && candidate.kind === "video" &&
    candidate.path === `media/${final.id}.mp4` && candidate.sha256 === final.digest);
}

/** A journal and media inventory hint only. Automatic recovery independently authenticates the exact final checkpoint. */
export function hasStoppedCompositionOutput(bundle: CompositionHistory): boolean {
  const { run } = bundle;
  if (!isStoppedCompositionRun(run)) return false;
  const events = bundle.events.flatMap(record => record.kind === "pipeline" && record.task_id === run.task_id ? [record.event] : []);
  const failure = events.at(-1);
  if (run.status === "failed" && (failure?.type !== "pipeline.failed" || canonicalCreationValue(failure.error) !== canonicalCreationValue(run.error))) return false;
  let matchingPipeline = false;
  let finalized = false;
  for (const event of events) {
    if (event.type === "pipeline.completed" || event.type === "pipeline.cancelled") return false;
    if (run.status === "interrupted" && event.type === "pipeline.failed" && event.error.code !== "WORKFLOW_FAILED" && event.error.code !== "TASK_INTERRUPTED") return false;
    if (event.type === "pipeline.started" || event.type === "pipeline.resumed") {
      matchingPipeline = event.pipeline_id === run.pipeline_id && event.pipeline_version === run.pipeline_version;
      if (!matchingPipeline || event.type === "pipeline.started") finalized = false;
    } else if (matchingPipeline && (event.type === "stage.completed" || event.type === "stage.started" && run.status === "interrupted")) {
      // The runner saves finalize -> null before emitting stage.completed. A process can exit between these writes.
      finalized = event.stage === "finalize";
    }
  }
  const captured = finalized && matchingPipeline ? capturedComposition(bundle) : undefined;
  return captured !== undefined && compositionArtifact(bundle, captured) !== undefined;
}

export function projectHistoryBundle(
  bundle: HistoryStoredBundle,
  context: HistoryProjectionContext = {},
): HistoryUtilityDetailV1 {
  const core = projectCore(bundle);
  const output = projectKnownOutput(bundle);
  const finalArtifact = finalVideoArtifact(bundle, output);
  const finalType = finalArtifact && videoTypeFromPath(finalArtifact.path);
  const finalMedia = finalArtifact && finalType && descriptor(finalArtifact, finalType, "final_playback");
  const frames = projectFrames(bundle.storyboard, bundle.artifacts);
  const allowLookup = hasTerminalDownloadFailure(bundle.run, bundle.events);
  const terminalDiagnostic = projectTerminalDiagnostic(bundle.run, bundle.events);
  const creationPreset = projectTaskCreationPreset(bundle, context);
  const persistenceWarning = output.persistence_warning ||
    (bundle.run.status === "completed" && bundle.metadata === undefined);
  const duration = output.duration_seconds ?? storyboardDuration(bundle.storyboard);
  const frameCount = output.frame_count ?? bundle.storyboard?.frames.length ?? 0;
  const isTerminal = TERMINAL_STATUSES.has(bundle.run.status);
  const failedSeries = hasFailedSeriesCheckpoint(bundle);
  const seriesInput = failedSeries ? seriesProductionInputSchema.safeParse(bundle.metadata?.input) : undefined;
  const seriesRecoveryAvailable = seriesInput?.success && !seriesInput.data.recovery &&
    bundle.events.some(row => row.kind === "pipeline" && row.task_id === bundle.run.task_id &&
      row.event.type === "stage.completed" && row.event.stage === "assess_series");
  const summary = historyTaskSummarySchema.parse({
    completed_at: normalizedCompletedAt(bundle),
    created_at: bundle.run.created_at,
    diagnostic_code: terminalDiagnostic?.code ?? null,
    duration_seconds: duration,
    export_available: isTerminal,
    frame_count: frameCount,
    has_final_video: finalMedia !== undefined && !output.stage_preview,
    ...(finalMedia && output.stage_preview ? { stage_preview: true } : {}),
    persistence_warning: persistenceWarning,
    pipeline_id: bundle.run.pipeline_id,
    ...(context.project_id === undefined ? {} : { project_id: context.project_id }),
    resumable: bundle.run.status === "interrupted" || failedSeries || hasStoppedCompositionOutput(bundle),
    ...(seriesRecoveryAvailable ? { series_recovery_available: true } : {}),
    ...(context.series_supplement_available ? { series_supplement_available: true } : {}),
    schema_version: 1,
    similar_task_available: creationPreset !== undefined,
    status: bundle.run.status,
    task_id: bundle.run.task_id,
    title: context.display_title ?? core.title,
    updated_at: normalizedUpdatedAt(bundle.run),
  });

  const rawResult=bundle.metadata?.result;
  const report=styleLocalEffectsReportSchema.safeParse(rawResult&&typeof rawResult==="object"&&!Array.isArray(rawResult)?rawResult.style_effects:undefined);
  const styleExecution=report.success&&bundle.run.status==="completed"&&report.data.task_id===bundle.run.task_id&&report.data.output.task_id===bundle.run.task_id&&report.data.output.digest===finalMedia?.digest&&(report.data.root.scope.kind==="global"||report.data.root.scope.project_id===context.project_id)?summarizeStyleExecution(report.data):undefined;
  return historyUtilityDetailSchema.parse({...(styleExecution?{style_execution:styleExecution}:{}),
    ...(creationPreset === undefined ? {} : { creation_preset: creationPreset }),
    delete_eligible: isTerminal,
    export_eligible: summary.export_available,
    facts: core.facts,
    ...(finalMedia === undefined ? {} : { final_media: finalMedia }),
    ...(output.last_frame_artifact && { last_frame: descriptor(output.last_frame_artifact, "image/jpeg", "frame_preview") }),
    frames,
    ...(context.resource_usage === undefined
      ? {}
      : { resource_usage: context.resource_usage }),
    schema_version: 1,
    summary,
    ...(allowLookup && { allow_cloud_task_lookup: true }),
    terminal_diagnostic: allowLookup && terminalDiagnostic
      ? { ...terminalDiagnostic, message: "Video result download or validation failed" }
      : terminalDiagnostic,
    warnings: persistenceWarning ? [PERSISTENCE_WARNING] : [],
  });
}

export function resolveHistoryFinalVideoArtifact(
  bundle: HistoryStoredBundle,
): ArtifactRecord | undefined {
  return resolveHistoryOutputArtifacts(bundle).video;
}

export function resolveHistoryOutputArtifacts(bundle: HistoryStoredBundle) {
  const output = projectKnownOutput(bundle);
  return { video: finalVideoArtifact(bundle, output), last_frame: output.last_frame_artifact };
}

export function projectUnavailableHistorySummary(
  run: TaskRunV1,
  context: HistoryProjectionContext = {},
): HistoryTaskSummaryV1 {
  const isTerminal = TERMINAL_STATUSES.has(run.status);
  return historyTaskSummarySchema.parse({
    completed_at: null,
    created_at: run.created_at,
    diagnostic_code: "STORAGE_FAILED",
    duration_seconds: null,
    export_available: isTerminal,
    frame_count: 0,
    has_final_video: false,
    persistence_warning: true,
    pipeline_id: run.pipeline_id,
    ...(context.project_id === undefined ? {} : { project_id: context.project_id }),
    resumable: run.status === "interrupted",
    schema_version: 1,
    similar_task_available: false,
    status: run.status,
    task_id: run.task_id,
    title: context.display_title ?? pipelineTitle(run.pipeline_id),
    updated_at: normalizedUpdatedAt(run),
  });
}

function projectCore(bundle: HistoryStoredBundle): ProjectionCore {
  const input = bundle.metadata?.input;
  switch (bundle.run.pipeline_id) {
    case "creation.compose": {
      const cuts = frameCutInputSchema.safeParse(input);
      if (!cuts.success) return fallbackCore(bundle.run.pipeline_id);
      return {
        facts: sortFacts([fact("resource_count","Resources",cuts.data.clips.length)]),
        title: pipelineTitle(bundle.run.pipeline_id),
      };
    }
    case "standard": {
      const parsed = standardInputSchema.safeParse(input);
      if (!parsed.success) return fallbackCore(bundle.run.pipeline_id);
      const selection = "provider_id" in parsed.data.visual
        ? parsed.data.visual
        : undefined;
      return {
        facts: sortFacts([
          fact("mode", "Mode", parsed.data.mode),
          fact("template_id", "Template", parsed.data.template.id),
          ...(parsed.data.mode === "fixed"
            ? [fact("split_mode", "Split mode", parsed.data.split_mode)]
            : []),
          ...selectionFacts(selection),
        ]),
        title: safeTitle(
          parsed.data.title,
          bundle.storyboard?.title,
          pipelineTitle(bundle.run.pipeline_id),
        ),
      };
    }
    case "asset-based": {
      const parsed = assetBasedInputSchema.safeParse(input);
      if (!parsed.success) return fallbackCore(bundle.run.pipeline_id);
      const selection = parsed.data.animation.mode === "provider"
        ? parsed.data.animation.selection
        : parsed.data.analysis_selection;
      return {
        facts: sortFacts([
          fact("resource_count", "Resources", parsed.data.assets.length),
          fact("template_id", "Template", parsed.data.template.id),
          ...selectionFacts(selection),
        ]),
        title: safeTitle(
          parsed.data.title,
          bundle.storyboard?.title,
          pipelineTitle(bundle.run.pipeline_id),
        ),
      };
    }
    case "digital-human": {
      const parsed = digitalHumanInputSchema.safeParse(input);
      if (!parsed.success) return fallbackCore(bundle.run.pipeline_id);
      return {
        facts: sortFacts([
          fact("mode", "Mode", parsed.data.mode),
          fact(
            "resource_count",
            "Resources",
            parsed.data.mode === "product" ? 2 : 1,
          ),
          ...selectionFacts(parsed.data.video.selection),
        ]),
        title: parsed.data.mode === "product"
          ? safeTitle(parsed.data.product_name, pipelineTitle(bundle.run.pipeline_id))
          : pipelineTitle(bundle.run.pipeline_id),
      };
    }
    case "image-to-video": {
      const parsed = imageToVideoInputSchema.safeParse(input);
      if (!parsed.success) return fallbackCore(bundle.run.pipeline_id);
      return {
        facts: sortFacts([
          fact("resource_count", "Resources", parsed.data.media?.length ?? parsed.data.images.length),
          ...selectionFacts(parsed.data.selection),
        ]),
        title: pipelineTitle(bundle.run.pipeline_id),
      };
    }
    case "action-transfer": {
      const parsed = actionTransferInputSchema.safeParse(input);
      if (!parsed.success) return fallbackCore(bundle.run.pipeline_id);
      return {
        facts: sortFacts([
          fact("resource_count", "Resources", 2),
          ...selectionFacts(parsed.data.selection),
        ]),
        title: pipelineTitle(bundle.run.pipeline_id),
      };
    }

    default:
      return { facts: [], title: "Untitled task" };
  }
}

function projectKnownOutput(bundle: HistoryStoredBundle): KnownOutputFacts {
  const output = completedOutput(bundle.events, bundle.run.task_id);
  if (output === undefined) return emptyOutputFacts();
  switch (bundle.run.pipeline_id) {
    case "creation.compose": {
      const cuts = frameCutOutputSchema.safeParse(output);
      if (cuts.success) {
        const {run,metadata} = bundle;
        const input = frameCutInputSchema.safeParse(metadata?.input);
        const {final_video:ref,byte_count,duration_frames} = cuts.data;
        if (run.status !== "completed" || run.task_id !== ref.task_id || run.pipeline_version !== cuts.data.pipeline.version ||
          !input.success || !metadata || metadata.status !== "completed" || metadata.task_id !== run.task_id ||
          metadata.created_at !== run.created_at || canonicalCreationValue(metadata.result) !== canonicalCreationValue(cuts.data) ||
          frameCutPlan(input.data).render_frames !== duration_frames) return emptyOutputFacts();
        return {
          duration_seconds: cuts.data.probe.format.duration,
          final_artifact: bundle.artifacts.find(record => record.task_id === ref.task_id && record.kind === "video" &&
            record.path === `media/${ref.id}.mp4` && record.sha256 === ref.digest && record.size === byte_count),
          frame_count: input.data.clips.length,
          persistence_warning: false,
        };
      }
      const parsed = creationCompositionOutputSchema.safeParse(output);
      if (!parsed.success || parsed.data.task_id !== bundle.run.task_id ||
        bundle.run.pipeline_version !== parsed.data.pipeline.version || bundle.run.status !== "completed") return emptyOutputFacts();
      const probe = normalizedProbeSchema.safeParse(parsed.data.probe);
      let evidence = compositionEvidenceSchema.safeParse(parsed.data.evidence);
      if (!evidence.success) {
        const captured = capturedComposition(bundle);
        if (!captured || canonicalCreationValue(compositionCompletionOutput(captured)) !== canonicalCreationValue(parsed.data)) return emptyOutputFacts();
        evidence = compositionEvidenceSchema.safeParse(captured.evidence);
      }
      if (!probe.success || !evidence.success || evidence.data.work.id !== parsed.data.work.id ||
        evidence.data.work.revision !== parsed.data.work.revision) return emptyOutputFacts();
      return {
        duration_seconds: probe.data.format.duration,
        final_artifact: compositionArtifact(bundle, parsed.data),
        ...(parsed.data.variant.id === "ready_prefix" ? { stage_preview: true } : {}),
        // History frame_count describes storyboard shots, not decoded media frames.
        frame_count: null,
        persistence_warning: false,
      };
    }
    case "short-drama": {
      const parsed = shortDramaPipelineOutputSchema.safeParse(output);
      if (!parsed.success || parsed.data.task_id !== bundle.run.task_id ||
        bundle.run.pipeline_version !== parsed.data.pipeline.version || bundle.run.status !== "completed") return emptyOutputFacts();
      const { final_video: final, inventory, media_summary: probe } = parsed.data;
      const publication = inventory.find(item =>
        item.operation === "final" && item.artifact.id === final.id &&
        item.artifact.digest === final.digest &&
        (item.path === `media/${final.id}.mp4` || item.path === `production/media/${final.digest}.mp4`)
      );
      const artifact = publication && bundle.artifacts.find(candidate =>
        candidate.task_id === final.task_id && candidate.kind === "video" &&
        candidate.path === publication.path && candidate.sha256 === final.digest &&
        candidate.size === publication.size_bytes
      );
      return {
        duration_seconds: probe.format.duration,
        final_artifact: artifact,
        frame_count: new Set(inventory.flatMap(item =>
          item.operation === "visual" && item.frame_index !== null ? [item.frame_index] : []
        )).size,
        persistence_warning: false,
      };
    }
    case "standard": {
      const parsed = standardOutputSchema.safeParse(output);
      return parsed.success
        ? {
          duration_seconds: parsed.data.duration_seconds,
          final_path: parsed.data.storyboard.final_video_path ?? undefined,
          frame_count: parsed.data.frame_count,
          persistence_warning: parsed.data.warnings.length > 0,
        }
        : emptyOutputFacts();
    }
    case "asset-based": {
      const parsed = assetBasedOutputSchema.safeParse(output);
      return parsed.success
        ? {
          duration_seconds: parsed.data.duration_seconds,
          final_path: parsed.data.storyboard.final_video_path ?? undefined,
          frame_count: parsed.data.frame_count,
          persistence_warning: parsed.data.warnings.length > 0,
        }
        : emptyOutputFacts();
    }
    case "digital-human": {
      const parsed = digitalHumanOutputSchema.safeParse(output);
      return parsed.success
        ? {
          duration_seconds: parsed.data.final_video.probe.format.duration,
          final_path: parsed.data.final_video.path,
          frame_count: 0,
          persistence_warning: parsed.data.warnings.length > 0,
        }
        : emptyOutputFacts();
    }
    case "image-to-video": {
      const parsed = imageToVideoOutputSchema.safeParse(output);
      if (!parsed.success) return emptyOutputFacts();
      const result = parsed.data;
      const video = result.final_video;
      const facts = {
        duration_seconds: video.probe.format.duration,
        final_path: video.path,
        frame_count: 0,
        persistence_warning: result.warnings.length > 0,
      };
      if (!isHappyWanSelection(result.selection)) return facts;
      const ownsOutput = bundle.run.status === "completed" && result.task_id === bundle.run.task_id &&
        result.pipeline.version === bundle.run.pipeline_version;
      const finalArtifact = ownsOutput ? bundle.artifacts.find(artifact =>
        artifact.kind === "video" && artifact.task_id === result.task_id && artifact.path === video.path &&
        artifact.sha256 === video.artifact.digest && artifact.size === video.size) : undefined;
      const lastFrame = result.last_frame;
      const lastFrameArtifact = finalArtifact && lastFrame && bundle.artifacts.find(artifact =>
        artifact.kind === "image" && artifact.task_id === result.task_id && artifact.path === `media/${lastFrame.id}.jpg` &&
        artifact.sha256 === lastFrame.digest && artifact.size > 0);
      return { ...facts, match_published_video: true, final_artifact: finalArtifact, last_frame_artifact: lastFrameArtifact };
    }
    case "action-transfer": {
      const parsed = actionTransferOutputSchema.safeParse(output);
      return parsed.success
        ? {
          duration_seconds: parsed.data.final_video.probe.format.duration,
          final_path: parsed.data.final_video.path,
          frame_count: 0,
          persistence_warning: parsed.data.warnings.length > 0,
        }
        : emptyOutputFacts();
    }
    default:
      return emptyOutputFacts();
  }
}

function completedOutput(events: readonly TaskEventRecordV1[], taskId: string): unknown {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.kind === "pipeline" && event.task_id === taskId && event.event.type === "pipeline.completed") {
      return event.event.output;
    }
  }
  return undefined;
}

function emptyOutputFacts(): KnownOutputFacts {
  return {
    duration_seconds: null,
    frame_count: null,
    persistence_warning: false,
  };
}

function finalVideoArtifact(
  bundle: HistoryStoredBundle,
  output: KnownOutputFacts,
): ArtifactRecord | undefined {
  if (output.match_published_video || bundle.run.pipeline_id === "creation.compose" || bundle.run.pipeline_id === "short-drama") {
    return output.final_artifact;
  }
  const candidates = [
    output.final_path,
    bundle.storyboard?.final_video_path ?? undefined,
    "video/final.mp4",
    "video/final.mov",
    "final/video.mp4",
    "final/video.mov",
    "final.mp4",
    "final.mov",
  ].filter((value): value is string => value !== undefined);
  for (const path of candidates) {
    const artifact = bundle.artifacts.find((candidate) => candidate.path === path);
    if (
      artifact !== undefined &&
      artifact.kind === "video" &&
      artifact.task_id === bundle.run.task_id &&
      videoTypeFromPath(artifact.path) !== undefined
    ) {
      return artifact;
    }
  }
  return undefined;
}

function projectFrames(
  value: Storyboard | undefined,
  artifacts: readonly ArtifactRecord[],
): HistoryUtilityDetailV1["frames"] {
  if (value === undefined) return [];
  const indexes = new Set<number>();
  return [...value.frames].sort((left, right) => left.index - right.index)
    .flatMap((frame) => {
      if (indexes.has(frame.index)) return [];
      indexes.add(frame.index);
      const paths = frame.media_type === "video"
        ? [frame.video_path]
        : frame.media_type === "image"
        ? [frame.composed_image_path, frame.image_path]
        : [frame.video_path, frame.composed_image_path, frame.image_path];
      const artifact = paths
        .filter((path): path is string => path !== null)
        .map((path) => artifacts.find((candidate) => candidate.path === path))
        .find((candidate): candidate is ArtifactRecord => candidate !== undefined);
      const type = artifact === undefined ? undefined : mediaType(artifact.path);
      const media =
        artifact !== undefined &&
          type !== undefined
          ? descriptor(artifact, type, "frame_preview")
          : undefined;
      return [{
        duration_seconds: frame.duration,
        index: frame.index,
        ...(media === undefined ? {} : { media }),
        media_kind: media === undefined
          ? frame.media_type
          : type?.startsWith("video/")
          ? "video"
          : "image",
        narration: safeTitle(frame.narration, `Frame ${frame.index + 1}`),
        schema_version: 1 as const,
      }];
    });
}

export function projectCloudTasks(
  { artifacts, run }: HistoryStoredBundle,
  rows: CloudTaskSummaryV1[],
): HistoryUtilityDetailV1["cloud_tasks"] {
  if (run.status !== "failed" && run.status !== "interrupted") {
    return rows.map(row => ({ ...row, can_recover: false }));
  }
  const files = new Map(artifacts.map(file => [file.path, file]));
  return rows.map(row => {
    const { artifact } = row;
    if (!artifact || artifact.task_id !== run.task_id) return row;
    for (const ext of Object.values(previewMediaExtensions)) {
      const path = `media/${artifact.id}.${ext}`;
      const file = files.get(path);
      const type = mediaType(path);
      if (type?.startsWith(`${artifact.kind}/`) && file?.task_id === run.task_id &&
          file.kind === artifact.kind && file.sha256 === artifact.digest) {
        return { ...row, media: descriptor(file, type, "frame_preview") };
      }
    }
    return row;
  });
}

function descriptor(
  artifact: ArtifactRecord,
  media_type: HistoryMediaDescriptorV1["media_type"],
  purpose: HistoryMediaDescriptorV1["purpose"],
): HistoryMediaDescriptorV1 {
  return {
    digest: artifact.sha256,
    media_type,
    path: artifact.path,
    purpose,
    schema_version: 1,
    size: artifact.size,
    task_id: artifact.task_id,
  };
}

function mediaType(
  path: string,
): HistoryMediaDescriptorV1["media_type"] | undefined {
  const lower = path.toLowerCase();
  const videoType = videoTypeFromPath(lower);
  if (videoType) return videoType;
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  return undefined;
}

// Older runs saved a generic terminal error even after a verified media failure.
// Only use an unambiguous receipt from the final attempt to refine its display.
export function hasTerminalDownloadFailure(run: TaskRunV1, events: readonly TaskEventRecordV1[]): boolean {
  if (run.status !== "failed" || run.pipeline_id !== "standard" ||
      run.error?.code !== "PROVIDER_TRANSIENT" || run.error.retryable ||
      run.error.diagnostic?.provider || run.error.message !== "Video provider is temporarily unavailable") {
    return false;
  }
  const owned = events.filter(row => row.task_id === run.task_id);
  const terminal = owned.findLast(row => row.kind === "pipeline");
  const stage = owned.findLast(row => row.kind === "pipeline" && (
    row.event.type === "stage.started" || row.event.type === "stage.completed" ||
    row.event.type === "pipeline.started" || row.event.type === "pipeline.resumed"
  ));
  if (terminal?.kind !== "pipeline" || terminal.event.type !== "pipeline.failed" ||
      terminal.event.error.code !== run.error.code || terminal.event.error.message !== run.error.message ||
      terminal.event.error.retryable !== run.error.retryable ||
      stage?.kind !== "pipeline" || stage.event.type !== "stage.started" || stage.event.stage !== "produce_assets") return false;
  const receipts = owned.filter(row =>
    row.journal_sequence > stage.journal_sequence && row.journal_sequence < terminal.journal_sequence &&
    row.kind === "trace" && row.event.name === "direct-media.safe-failure");
  if (receipts.length !== 1) return false;
  const receipt = readDirectMediaSafeFailure(receipts[0]!, run.task_id);
  return receipt?.code === "DOWNLOAD_FAILED" && receipt.phase === "download" && !receipt.retryable;
}

function projectTerminalDiagnostic(
  run: TaskRunV1,
  events: readonly TaskEventRecordV1[],
): HistoryUtilityErrorV1 | null {
  if (run.status !== "failed" && run.status !== "cancelled" && run.status !== "interrupted") return null;
  const eventError = [...events].reverse().find((record) =>
    record.kind === "pipeline" &&
    (record.event.type === "pipeline.failed" ||
      record.event.type === "pipeline.cancelled")
  );
  const candidate = run.error ?? (
    eventError?.kind === "pipeline" &&
      (eventError.event.type === "pipeline.failed" ||
        eventError.event.type === "pipeline.cancelled")
      ? eventError.event.error
      : undefined
  );
  if (candidate !== undefined) {
    const parsed = historyUtilityErrorSchema.safeParse(candidate);
    if (parsed.success) return parsed.data;
    const code = onePixErrorCodeSchema.safeParse(candidate.code);
    return {
      code: code.success ? code.data : "WORKFLOW_FAILED",
      message: fixedDiagnosticMessage(run.status),
      retryable: candidate.retryable === true,
    };
  }
  if (run.status === "interrupted") {
    return {
      code: "TASK_INTERRUPTED",
      message: "Task interrupted",
      retryable: true,
    };
  }
  return null;
}

function fixedDiagnosticMessage(status: TaskRunV1["status"]): string {
  if (status === "cancelled") return "Task cancelled";
  if (status === "interrupted") return "Task interrupted";
  return "Task failed";
}

function normalizedCompletedAt(bundle: HistoryStoredBundle): string | null {
  const value = bundle.metadata?.completed_at ?? null;
  return value !== null && instant(value) >= instant(bundle.run.created_at)
    ? value
    : null;
}

function normalizedUpdatedAt(run: TaskRunV1): string {
  return instant(run.updated_at) >= instant(run.created_at)
    ? run.updated_at
    : run.created_at;
}

function instant(value: string): number {
  return Date.parse(/(?:Z|[+-][0-9]{2}:[0-9]{2})$/u.test(value)
    ? value
    : `${value}Z`);
}

function storyboardDuration(value: Storyboard | undefined): number | null {
  return value !== undefined && Number.isFinite(value.total_duration)
    ? value.total_duration
    : null;
}


function fallbackCore(pipelineId: string): ProjectionCore {
  return { facts: [], title: pipelineTitle(pipelineId) };
}

function pipelineTitle(pipelineId: string): string {
  return PIPELINE_TITLES[pipelineId] ?? "Untitled task";
}

function safeTitle(...candidates: readonly unknown[]): string {
  for (const candidate of candidates) {
    const parsed = normalizedRendererTextSchema.safeParse(candidate);
    if (parsed.success && [...parsed.data].length <= 256) {
      return parsed.data;
    }
  }
  return "Untitled task";
}

function selectionFacts(selection: {
  readonly model_id: string;
  readonly provider_id: string;
  readonly workflow_id?: string | undefined;
} | undefined): HistoryFactV1[] {
  if (selection === undefined) return [];
  return [
    fact("model_id", "Model", selection.model_id),
    fact("provider_id", "Provider", selection.provider_id),
    fact(
      "source_kind",
      "Source",
      selection.workflow_id === undefined ? "direct" : "workflow",
    ),
    ...(selection.workflow_id === undefined
      ? []
      : [fact("workflow_id", "Workflow", selection.workflow_id)]),
  ].filter((value): value is HistoryFactV1 => value !== undefined);
}

function fact(
  key: string,
  label: string,
  value: unknown,
): HistoryFactV1 | undefined {
  if (typeof value === "string" && !normalizedRendererTextSchema.safeParse(value).success) {
    return undefined;
  }
  const parsed = historyFactSchema.safeParse({ key, label, value });
  return parsed.success ? parsed.data : undefined;
}

function sortFacts(
  facts: readonly (HistoryFactV1 | undefined)[],
): readonly HistoryFactV1[] {
  return facts.filter((value): value is HistoryFactV1 => value !== undefined)
    .sort((left, right) => left.key.localeCompare(right.key, "en-US"));
}

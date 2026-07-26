import type { PipelineStepRuntime } from "@onepix/application";
import {
  type ArtifactRef,
  type RelativeArtifactPath,
} from "@onepix/domain";
import {
  isCanonicalVideoProbe,
  normalizedProbeSchema,
  planBgm,
  planConcat,
  type IntendedArtifact,
  type MediaJob,
  type NormalizedProbe,
} from "@onepix/media";

import {
  cancellationError,
  isCancellation,
} from "../../cancellation.js";
import {
  standardArtifactInventoryItemSchema,
  standardContextSchema,
  type StandardContextV1,
} from "../contracts.js";
import { StandardProgress } from "../progress.js";
import {
  standardMeasuredPublishedArtifactSchema,
  type StandardMeasuredPublishedArtifact,
  type StandardServices,
} from "../services.js";

const postProductionFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Standard post-production failed",
  retryable: false,
});

type ConcatJob = Extract<MediaJob, { readonly kind: "concat" }>;
type BgmJob = Extract<MediaJob, { readonly kind: "mixBgm" }>;
type InventoryItem = StandardContextV1["inventory"][number];

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

function outputArtifact(
  taskId: StandardContextV1["task_id"],
  operation: "concat" | "final",
): IntendedArtifact {
  return {
    id: `art_${"0".repeat(24)}${operation === "concat" ? "cc" : "fn"}`,
    kind: "video",
    schema_version: 1,
    task_id: taskId,
  };
}

function sameIntendedArtifact(
  artifact: ArtifactRef,
  output: IntendedArtifact,
): boolean {
  return (
    artifact.id === output.id &&
    artifact.kind === output.kind &&
    artifact.schema_version === output.schema_version &&
    artifact.task_id === output.task_id
  );
}

function sameProbe(left: NormalizedProbe, right: NormalizedProbe): boolean {
  return (
    left.format.duration === right.format.duration &&
    left.format.format_name === right.format.format_name &&
    left.streams.length === right.streams.length &&
    left.streams.every((stream, index) => {
      const other = right.streams[index];
      if (
        other === undefined ||
        stream.codec_name !== other.codec_name ||
        stream.codec_type !== other.codec_type
      ) {
        return false;
      }
      if (stream.codec_type === "audio") {
        return (
          other.codec_type === "audio" &&
          stream.channels === other.channels &&
          stream.sample_rate === other.sample_rate
        );
      }
      return (
        other.codec_type === "video" &&
        stream.height === other.height &&
        stream.pixel_format === other.pixel_format &&
        stream.r_frame_rate === other.r_frame_rate &&
        stream.width === other.width
      );
    })
  );
}

function parsePublished(
  value: unknown,
  output: IntendedArtifact,
  expectedPath: RelativeArtifactPath,
): StandardMeasuredPublishedArtifact {
  const parsed = standardMeasuredPublishedArtifactSchema.safeParse(value);
  if (
    !parsed.success ||
    !sameIntendedArtifact(parsed.data.artifact, output) ||
    parsed.data.path !== expectedPath
  ) {
    throw postProductionFailure;
  }
  return parsed.data;
}

function requireProducedContext(
  value: unknown,
  runtime: Pick<PipelineStepRuntime, "taskId">,
): {
  readonly context: StandardContextV1;
  readonly segments: readonly {
    readonly artifact: ArtifactRef;
    readonly duration: number;
  }[];
} {
  const parsed = standardContextSchema.safeParse(value);
  if (!parsed.success) throw postProductionFailure;
  const context = parsed.data;
  const storyboard = context.storyboard;
  if (
    context.task_id !== runtime.taskId ||
    context.final_probe !== null ||
    context.final_video !== null ||
    context.warnings.length !== 0 ||
    storyboard === null ||
    storyboard.completed_at !== null ||
    storyboard.content_metadata !== null ||
    storyboard.final_video_path !== null ||
    storyboard.frames.length === 0 ||
    context.progress.completed_work !== context.progress.total_work ||
    context.inventory.some((item) =>
      item.operation === "concat" || item.operation === "final"
    )
  ) {
    throw postProductionFailure;
  }

  const segments = storyboard.frames.map((frame, index) => {
    const matches = context.inventory.filter((item) =>
      item.operation === "segment" && item.frame_index === frame.index
    );
    if (
      frame.index !== index ||
      frame.duration <= 0 ||
      frame.video_segment_path === null ||
      matches.length !== 1 ||
      matches[0]!.path !== frame.video_segment_path
    ) {
      throw postProductionFailure;
    }
    return {
      artifact: matches[0]!.artifact,
      duration: frame.duration,
    };
  });
  if (
    context.inventory.filter((item) => item.operation === "segment").length !==
      segments.length
  ) {
    throw postProductionFailure;
  }
  return { context, segments };
}

function requireCanonical(
  probeValue: unknown,
  expectation: {
    readonly audio_channels?: 1 | 2;
    readonly duration_ms: number;
  },
): NormalizedProbe {
  const parsed = normalizedProbeSchema.safeParse(probeValue);
  if (!parsed.success || !isCanonicalVideoProbe(parsed.data, expectation)) {
    throw postProductionFailure;
  }
  return parsed.data;
}

function inventoryItem(
  operation: "concat" | "final",
  publication: StandardMeasuredPublishedArtifact,
): InventoryItem {
  const parsed = standardArtifactInventoryItemSchema.safeParse({
    artifact: publication.artifact,
    frame_index: null,
    operation,
    path: publication.path,
    size_bytes: publication.size,
  });
  if (!parsed.success) throw postProductionFailure;
  return parsed.data;
}

async function collectSegments(
  segments: readonly {
    readonly artifact: ArtifactRef;
    readonly duration: number;
  }[],
  services: StandardServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
  progress: StandardProgress,
): Promise<ConcatJob["segments"]> {
  const measured: ConcatJob["segments"][number][] = [];
  for (const segment of segments) {
    const durationMs = Math.round(segment.duration * 1_000);
    const probe = requireCanonical(
      await services.media.probe(segment.artifact, signal),
      { duration_ms: durationMs },
    );
    measured.push({ artifact: segment.artifact, probe });
    await runtime.emitProgress(progress.complete());
  }
  return measured;
}

async function publishConcat(
  context: StandardContextV1,
  segments: ConcatJob["segments"],
  services: StandardServices,
  signal: AbortSignal,
): Promise<{
  readonly job: ConcatJob;
  readonly publication: StandardMeasuredPublishedArtifact;
}> {
  const output = outputArtifact(context.task_id, "concat");
  const job = planConcat({ output, segments });
  const path = `media/${output.id}.mp4` as RelativeArtifactPath;
  const publication = parsePublished(
    await services.media.concat(job, signal),
    output,
    path,
  );
  requireCanonical(publication.probe, {
    audio_channels: job.audio_channels,
    duration_ms: job.duration_ms,
  });
  return { job, publication };
}

async function publishFinal(
  context: StandardContextV1,
  concat: StandardMeasuredPublishedArtifact,
  services: StandardServices,
  signal: AbortSignal,
): Promise<{
  readonly job: BgmJob;
  readonly publication: StandardMeasuredPublishedArtifact;
}> {
  const output = outputArtifact(context.task_id, "final");
  const bgm = context.input.bgm;
  const job = planBgm({
    mode: bgm.mode,
    ...(bgm.music === null ? {} : { music: bgm.music }),
    musicVolume: bgm.volume,
    output,
    video: concat.artifact,
    videoProbe: concat.probe,
  });
  const path = `media/${output.id}.mp4` as RelativeArtifactPath;
  const publication = parsePublished(
    await services.media.mixBgm(job, signal),
    output,
    path,
  );
  requireCanonical(publication.probe, {
    audio_channels: job.audio_channels,
    duration_ms: job.timeline_ms,
  });
  return { job, publication };
}

export async function postProduction(
  contextValue: StandardContextV1,
  services: StandardServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
): Promise<StandardContextV1> {
  try {
    const { context, segments } = requireProducedContext(contextValue, runtime);
    const progress = new StandardProgress(segments.length + 3);
    const measuredSegments = await collectSegments(
      segments,
      services,
      signal,
      runtime,
      progress,
    );
    const concat = await publishConcat(
      context,
      measuredSegments,
      services,
      signal,
    );
    await runtime.emitProgress(progress.complete());
    const final = await publishFinal(
      context,
      concat.publication,
      services,
      signal,
    );
    await runtime.emitProgress(progress.complete());
    const finalProbe = requireCanonical(
      await services.media.probe(final.publication.artifact, signal),
      {
        audio_channels: final.job.audio_channels,
        duration_ms: final.job.timeline_ms,
      },
    );
    if (!sameProbe(finalProbe, final.publication.probe)) {
      throw postProductionFailure;
    }
    await runtime.emitProgress(progress.complete());

    const parsed = standardContextSchema.safeParse({
      ...context,
      final_probe: finalProbe,
      final_video: final.publication.artifact,
      inventory: [
        ...context.inventory,
        inventoryItem("concat", concat.publication),
        inventoryItem("final", final.publication),
      ],
      progress: {
        completed_work: progress.total,
        total_work: progress.total,
      },
    });
    if (!parsed.success) throw postProductionFailure;
    return deepFreeze(parsed.data);
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw postProductionFailure;
  }
}

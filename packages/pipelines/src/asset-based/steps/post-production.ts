import {
  artifactRefSchema,
  relativeArtifactPathSchema,
  storyboardSchema,
} from "@onepix/domain";
import {
  isCanonicalVideoProbe,
  normalizedProbeSchema,
  planBgm,
  planConcat,
  type IntendedArtifact,
  type NormalizedProbe,
} from "@onepix/media";
import { z } from "zod";

import {
  assetBasedArtifactInventoryItemSchema,
  assetBasedContextSchema,
  type AssetBasedContextV1,
} from "../contracts.js";
import type {
  AssetBasedMeasuredPublishedArtifact,
  AssetBasedPlanningRuntime,
  AssetBasedPostProductionServices,
} from "../services.js";
import { cancellationError, isCancellation, throwIfCancelled } from "../../cancellation.js";
import {
  assetBasedPostProductionFailure,
  deepFreezeAssetBased,
  parseAssetBasedProducedContext,
} from "./state.js";

const measuredSchema = z.object({
  artifact: artifactRefSchema,
  path: relativeArtifactPathSchema,
  probe: normalizedProbeSchema,
  size: z.number().int().min(0),
}).strict();

function postOutput(code: "cn" | "fn", taskId: string): IntendedArtifact {
  return {
    id: `art_${"0".repeat(24)}${code}`,
    kind: "video",
    schema_version: 1,
    task_id: taskId,
  };
}

function sameProbe(left: NormalizedProbe, right: NormalizedProbe): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function requireCanonical(
  value: unknown,
  durationMs: number,
): NormalizedProbe {
  const parsed = normalizedProbeSchema.safeParse(value);
  if (!parsed.success || !isCanonicalVideoProbe(parsed.data, { duration_ms: durationMs })) {
    throw assetBasedPostProductionFailure;
  }
  return parsed.data;
}

function requirePublication(
  value: unknown,
  output: IntendedArtifact,
): AssetBasedMeasuredPublishedArtifact {
  const parsed = measuredSchema.safeParse(value);
  const expectedPath = `media/${output.id}.mp4`;
  if (
    !parsed.success ||
    parsed.data.artifact.id !== output.id ||
    parsed.data.artifact.kind !== output.kind ||
    parsed.data.artifact.task_id !== output.task_id ||
    parsed.data.path !== expectedPath
  ) {
    throw assetBasedPostProductionFailure;
  }
  return parsed.data;
}

export async function postProduceAssetBased(
  contextValue: unknown,
  services: AssetBasedPostProductionServices,
  signal: AbortSignal,
  runtime: AssetBasedPlanningRuntime,
): Promise<AssetBasedContextV1> {
  try {
    const context = parseAssetBasedProducedContext(contextValue, runtime);
    throwIfCancelled(signal);
    const segments = [];
    for (const frame of context.storyboard!.frames) {
      const item = context.inventory.find((candidate) =>
        candidate.operation === "segment" && candidate.frame_index === frame.index
      );
      if (item === undefined) throw assetBasedPostProductionFailure;
      const durationMs = Math.round(frame.duration * 1_000);
      segments.push({
        artifact: item.artifact,
        probe: requireCanonical(
          await services.media.probe(item.artifact, signal),
          durationMs,
        ),
      });
    }
    const concatOutput = postOutput("cn", context.task_id);
    const concatJob = planConcat({ output: concatOutput, segments });
    const concat = requirePublication(
      await services.media.concat(concatJob, signal),
      concatOutput,
    );
    requireCanonical(concat.probe, concatJob.duration_ms);

    const finalOutput = postOutput("fn", context.task_id);
    const bgm = context.input.bgm;
    const finalJob = planBgm({
      mode: bgm.mode,
      ...(bgm.music === null ? {} : { music: bgm.music }),
      musicVolume: bgm.volume,
      output: finalOutput,
      video: concat.artifact,
      videoProbe: concat.probe,
    });
    const final = requirePublication(
      await services.media.mixBgm(finalJob, signal),
      finalOutput,
    );
    requireCanonical(final.probe, finalJob.timeline_ms);
    const finalProbe = requireCanonical(
      await services.media.probe(final.artifact, signal),
      finalJob.timeline_ms,
    );
    if (!sameProbe(finalProbe, final.probe)) throw assetBasedPostProductionFailure;
    const completedAt = runtime.clock.now().toISOString();
    const storyboard = storyboardSchema.parse({
      ...context.storyboard!,
      completed_at: completedAt,
      final_video_path: final.path,
      total_duration: finalProbe.format.duration,
    });
    const terminalInventory = [
      assetBasedArtifactInventoryItemSchema.parse({
        artifact: concat.artifact,
        frame_index: null,
        operation: "concat",
        path: concat.path,
        size_bytes: concat.size,
      }),
      assetBasedArtifactInventoryItemSchema.parse({
        artifact: final.artifact,
        frame_index: null,
        operation: "final",
        path: final.path,
        size_bytes: final.size,
      }),
    ];
    const parsed = assetBasedContextSchema.safeParse({
      ...context,
      final_probe: finalProbe,
      final_video: final.artifact,
      inventory: [...context.inventory, ...terminalInventory],
      progress: {
        ...context.progress,
        completed_work: context.progress.completed_work + 1,
      },
      storyboard,
    });
    if (!parsed.success) throw assetBasedPostProductionFailure;
    return deepFreezeAssetBased(parsed.data);
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw assetBasedPostProductionFailure;
  }
}

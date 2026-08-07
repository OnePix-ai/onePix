import type { JsonObject, PipelineStepRuntime } from "@onepix/application";
import {
  artifactRefSchema,
  relativeArtifactPathSchema,
  storyboardSchema,
  type ArtifactRef,
} from "@onepix/domain";
import {
  normalizedProbeSchema,
  planAudioConcat,
  type IntendedArtifact,
  type NormalizedProbe,
} from "@onepix/media";
import { parseSpeechRequest } from "@onepix/model-ports";
import { z } from "zod";

import {
  assetBasedArtifactInventoryItemSchema,
  assetBasedContextSchema,
  type AssetBasedContextV1,
} from "../contracts.js";
import type {
  AssetBasedMaterializedVisual,
  AssetBasedMeasuredPublishedArtifact,
  AssetBasedProductionServices,
  AssetBasedPublishedArtifact,
} from "../services.js";
import { cancellationError, isCancellation, throwIfCancelled } from "../../cancellation.js";
import {
  assetBasedPlanningStateFailure,
  assetBasedProductionFailure,
  deepFreezeAssetBased,
  parseAssetBasedInitializedContext,
} from "./state.js";

type InventoryItem = AssetBasedContextV1["inventory"][number];

const publishedSchema = z.object({
  artifact: artifactRefSchema,
  path: relativeArtifactPathSchema,
  size: z.number().int().min(0),
}).strict();
const measuredSchema = publishedSchema.extend({
  probe: normalizedProbeSchema,
}).strict();
const materializedSchema = publishedSchema.extend({
  probe: normalizedProbeSchema.nullable(),
}).strict();

const operationCodes = Object.freeze({
  animated: "av",
  audio_concat: "ac",
  materialized: "ma",
  segment: "sg",
  tail: "tl",
});

function operationToken(
  frameIndex: number,
  operation: keyof typeof operationCodes,
): string {
  return `${frameIndex.toString(36).padStart(24, "0")}${operationCodes[operation]}`;
}

function intended(
  frameIndex: number,
  operation: keyof typeof operationCodes,
  kind: IntendedArtifact["kind"],
  taskId: string,
): IntendedArtifact {
  return {
    id: `art_${operationToken(frameIndex, operation)}`,
    kind,
    schema_version: 1,
    task_id: taskId,
  };
}

function speechCorrelationId(frameIndex: number, narrationIndex: number): string {
  return `correlation_${frameIndex.toString(36).padStart(12, "0")}${
    narrationIndex.toString(36).padStart(12, "0")
  }sp`;
}

function requireOwnedArtifact<T extends AssetBasedPublishedArtifact>(
  value: T,
  taskId: string,
  kinds: readonly ArtifactRef["kind"][],
  expected?: IntendedArtifact,
): T {
  const artifact = value.artifact;
  if (
    artifact.task_id !== taskId ||
    !kinds.includes(artifact.kind) ||
    (expected !== undefined && (
      artifact.id !== expected.id ||
      artifact.kind !== expected.kind
    ))
  ) {
    throw assetBasedProductionFailure;
  }
  return value;
}

function requirePublished(
  value: unknown,
  taskId: string,
  kinds: readonly ArtifactRef["kind"][],
  expected?: IntendedArtifact,
): AssetBasedPublishedArtifact {
  const parsed = publishedSchema.safeParse(value);
  if (!parsed.success) throw assetBasedProductionFailure;
  return requireOwnedArtifact(
    parsed.data,
    taskId,
    kinds,
    expected,
  );
}

function requireMeasured(
  value: unknown,
  taskId: string,
  kinds: readonly ArtifactRef["kind"][],
  expected?: IntendedArtifact,
): AssetBasedMeasuredPublishedArtifact {
  const parsed = measuredSchema.safeParse(value);
  if (!parsed.success) throw assetBasedProductionFailure;
  const published = requireOwnedArtifact(
    parsed.data,
    taskId,
    kinds,
    expected,
  );
  if (
    !Number.isFinite(published.probe.format.duration) ||
    published.probe.format.duration <= 0
  ) {
    throw assetBasedProductionFailure;
  }
  return published;
}

function requireMaterialized(
  value: unknown,
  taskId: string,
  expected: IntendedArtifact,
): AssetBasedMaterializedVisual {
  const parsed = materializedSchema.safeParse(value);
  if (!parsed.success) throw assetBasedProductionFailure;
  return requireOwnedArtifact(
    parsed.data,
    taskId,
    [expected.kind],
    expected,
  );
}

function inventoryItem(
  frameIndex: number,
  operation: InventoryItem["operation"],
  published: AssetBasedPublishedArtifact,
): InventoryItem {
  return assetBasedArtifactInventoryItemSchema.parse({
    artifact: published.artifact,
    frame_index: frameIndex,
    operation,
    path: published.path,
    size_bytes: published.size,
  });
}

function audioDurationMs(probe: NormalizedProbe): number {
  const duration = Math.round(probe.format.duration * 1_000);
  if (
    duration <= 0 ||
    !probe.streams.some((stream) => stream.codec_type === "audio")
  ) {
    throw assetBasedProductionFailure;
  }
  return duration;
}

export async function produceAssetBasedAssets(
  contextValue: unknown,
  services: AssetBasedProductionServices,
  signal: AbortSignal,
  runtime?: PipelineStepRuntime,
): Promise<AssetBasedContextV1> {
  const context = parseAssetBasedInitializedContext(contextValue);
  const storyboard = context.storyboard!;
  const inventory: InventoryItem[] = [];
  const frames = [];
  let tailFrame: ArtifactRef | null = null;
  let totalDuration = 0;
  try {
    throwIfCancelled(signal);
    for (const [frameIndex, scene] of context.scenes.entries()) {
      const speechParts: AssetBasedMeasuredPublishedArtifact[] = [];
      for (const [narrationIndex, text] of scene.narrations.entries()) {
        const speech = requireMeasured(
          await services.assets.synthesizeSpeech({
            ...parseSpeechRequest({
            budget: {
              max_duration_seconds: 3_600,
              max_text_characters: 20_000,
            },
            correlation_id: speechCorrelationId(frameIndex, narrationIndex),
            format: "mp3",
            ...(context.input.speech.reference_audio === null
              ? {}
              : { reference_audio: context.input.speech.reference_audio }),
            speed: context.input.speech.speed,
            task_id: context.task_id,
            text,
            voice: context.input.speech.voice_id,
            }),
            selection: context.input.speech.mode === "workflow"
              ? context.input.speech.selection
              : null,
            workflow_key: `frame.${String(frameIndex)}.speech.${String(narrationIndex)}`,
          }, signal, runtime),
          context.task_id,
          ["audio"],
        );
        speechParts.push(speech);
        inventory.push(inventoryItem(frameIndex, "speech", speech));
      }
      const speech = speechParts.length === 1
        ? speechParts[0]!
        : requireMeasured(
          await services.media.concatAudio(planAudioConcat({
            inputs: speechParts.map((part) => ({
              artifact: part.artifact,
              probe: part.probe,
            })),
            output: intended(frameIndex, "audio_concat", "audio", context.task_id),
          }), signal),
          context.task_id,
          ["audio"],
          intended(frameIndex, "audio_concat", "audio", context.task_id),
        );
      if (speechParts.length > 1) {
        inventory.push(inventoryItem(frameIndex, "speech_concat", speech));
      }
      const materializedOutput = intended(
        frameIndex,
        "materialized",
        scene.asset.kind,
        context.task_id,
      );
      const materialized = requireMaterialized(
        await services.assets.materializeVisual({
          frame_index: frameIndex,
          kind: scene.asset.kind,
          output: materializedOutput,
          resource: scene.asset.resource,
          task_id: context.task_id,
        }, signal),
        context.task_id,
        materializedOutput,
      );
      inventory.push(inventoryItem(frameIndex, "materialized", materialized));

      let visual: AssetBasedPublishedArtifact = materialized;
      if (context.input.animation.mode === "provider" && scene.asset.kind === "image") {
        const { use_narration_audio_as_driving_audio, ...providerParameters } =
          context.input.animation.parameters;
        const animationOutput = intended(frameIndex, "animated", "video", context.task_id);
        visual = requireMeasured(
          await services.assets.animate({
            driving_audio: use_narration_audio_as_driving_audio === true
              ? speech.artifact
              : null,
            duration_seconds: Math.max(1, Math.ceil(speech.probe.format.duration)),
            frame_index: frameIndex,
            height: context.template!.canvas.height,
            output: animationOutput,
            parameters: providerParameters as JsonObject,
            prompt: scene.narrations.join(" "),
            reference: tailFrame ?? materialized.artifact,
            selection: context.input.animation.selection,
            task_id: context.task_id,
            width: context.template!.canvas.width,
          }, signal, runtime),
          context.task_id,
          ["video"],
          animationOutput,
        );
        inventory.push(inventoryItem(frameIndex, "animated", visual));
      }

      const segmentOutput = intended(frameIndex, "segment", "video", context.task_id);
      const segment = requireMeasured(
        await services.assets.composeScene({
          duration_ms: audioDurationMs(speech.probe),
          frame_index: frameIndex,
          narration: scene.narrations.join(" "),
          output: segmentOutput,
          parameters: {
            ...context.template!.default_parameters,
            ...(context.input.template_params ?? {}),
            frame_index: frameIndex,
            title: context.title!,
          },
          speech: speech.artifact,
          task_id: context.task_id,
          template: context.template!,
          video_fps: context.input.video_fps,
          visual: visual.artifact,
        }, signal),
        context.task_id,
        ["video"],
        segmentOutput,
      );
      inventory.push(inventoryItem(frameIndex, "segment", segment));

      if (context.input.animation.mode === "provider") {
        const tailOutput = intended(frameIndex, "tail", "image", context.task_id);
        const tail = requirePublished(
          await services.assets.extractTailFrame({
            frame_index: frameIndex,
            output: tailOutput,
            task_id: context.task_id,
            video: segment.artifact,
          }, signal),
          context.task_id,
          ["image"],
          tailOutput,
        );
        tailFrame = tail.artifact;
        inventory.push(inventoryItem(frameIndex, "tail", tail));
      }
      totalDuration += segment.probe.format.duration;
      const sourceFrame = storyboard.frames[frameIndex]!;
      frames.push({
        ...sourceFrame,
        audio_path: speech.path,
        duration: speech.probe.format.duration,
        image_path: visual.artifact.kind === "image" ? visual.path : null,
        media_type: visual.artifact.kind === "image" ? "image" : "video",
        video_path: visual.artifact.kind === "video" ? visual.path : null,
        video_segment_path: segment.path,
      });
      throwIfCancelled(signal);
    }
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw error === assetBasedProductionFailure
      ? error
      : assetBasedProductionFailure;
  }
  const producedStoryboard = storyboardSchema.parse({
    ...storyboard,
    frames,
    total_duration: totalDuration,
  });
  const parsed = assetBasedContextSchema.safeParse({
    ...context,
    inventory,
    progress: {
      ...context.progress,
      completed_work: context.progress.completed_work + 1,
    },
    storyboard: producedStoryboard,
    tail_frame: tailFrame,
  });
  if (!parsed.success) throw assetBasedPlanningStateFailure;
  return deepFreezeAssetBased(parsed.data);
}

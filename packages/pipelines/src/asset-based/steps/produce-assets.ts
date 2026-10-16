import {compileStylePrompt,pipelineProducedInputEvidenceSchema} from "@onepix/application";
import {productionNarrationEnabled} from "../../production-plan.js";
import {continuityVoicePin,continuitySpeechProjection} from "../../continuity-inputs.js";
import {parseStandardCapabilityResolveRequest,parseStandardCapabilityResolution} from "../../standard/descriptors.js";
import { materializePipelineEffects } from "../../pipeline-effects.js";
import { materializePipelineMusic } from "../../pipeline-music.js";
import { assetBasedAuthoringPlan } from "../authoring-plan.js";
import type { JsonObject, PipelineStepRuntime } from "@onepix/application";
import {
  resourceRefSchema,
  artifactRefSchema,
  relativeArtifactPathSchema,
  storyboardSchema,
  type ArtifactRef,
} from "@onepix/domain";
import {
  normalizedProbeSchema,
  planAudioConcat,
  type IntendedArtifact,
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
  generation_proof:pipelineProducedInputEvidenceSchema.shape.proof.optional(),
  style_receipt:resourceRefSchema.optional(),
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
    ...(published.style_receipt?{style_receipt:published.style_receipt}:{}),
    ...(published.generation_proof?{generation_proof:published.generation_proof}:{}),
    ...("probe" in published && published.probe ? { probe: published.probe } : {}),
  });
}

export async function produceAssetBasedAssets(
  contextValue: unknown,
  services: AssetBasedProductionServices,
  signal: AbortSignal,
  runtime?: PipelineStepRuntime,
): Promise<AssetBasedContextV1> {
  const context = parseAssetBasedInitializedContext(contextValue);
  const storyboard = context.storyboard!;
  const plan = assetBasedAuthoringPlan(context);
  const continuity_results:import("@onepix/application").ContinuityGenerationOutcome[]=[];
  const speeches: (NonNullable<AssetBasedContextV1["input"]["speech"]>|ReturnType<typeof continuitySpeechProjection>["speech"]|null)[]=[];
  // Resolve every pinned voice before any speech, native concatenation or visual effect.
  for(const shot of plan.shots){
    if(!productionNarrationEnabled(context.production_plan,shot.id,plan.narration)){speeches.push(null);continue;}
    const pin=plan.narration&&context.input.speech?continuityVoicePin(context,shot.id):undefined;
    let speech=context.input.speech;
    if(pin){
      const request=parseStandardCapabilityResolveRequest({media_kind:"audio",registry_identity:pin.selection.workflow_id??null,selection:pin.selection});
      const descriptor=services.capabilities?parseStandardCapabilityResolution(request,await services.capabilities.resolve(request,signal)):{selection:pin.selection};
      const projected=continuitySpeechProjection(context,shot.id,descriptor);continuity_results.push(...projected.outcomes);
      speeches.push(projected.speech??speech);
    }else speeches.push(speech);
  }
  const inventory: InventoryItem[] = [];
  const frames = [];
  let tailFrame: AssetBasedPublishedArtifact | null = null;
  let totalDuration = 0;
  try {
    throwIfCancelled(signal);
    for (const [frameIndex, scene] of context.scenes.entries()) {
      const authored = plan.shots[frameIndex]!;
      const strategy = plan.strategies[frameIndex]!;
      const duration = authored.duration_frames * plan.output.fps.denominator / plan.output.fps.numerator;
      const speechConfiguration=speeches[frameIndex];
      const speechParts: AssetBasedMeasuredPublishedArtifact[] = [];
      for (const [narrationIndex, text] of scene.narrations.entries()) {
        if (!plan.narration || !speechConfiguration) break;
        const speech = requireMeasured(
          await services.assets.synthesizeSpeech({
            ...parseSpeechRequest({
            budget: {
              max_duration_seconds: 3_600,
              max_text_characters: 20_000,
            },
            correlation_id: speechCorrelationId(frameIndex, narrationIndex),
            format: "wav",
            ...(speechConfiguration.reference_audio === null
              ? {}
              : { reference_audio: speechConfiguration.reference_audio }),
            speed: speechConfiguration.speed,
            task_id: context.task_id,
            text,
            voice: speechConfiguration.voice_id,
            }),
            selection: speechConfiguration.selection,
            workflow_key: `frame.${String(frameIndex)}.speech.${String(narrationIndex)}`,
          }, signal, runtime),
          context.task_id,
          ["audio"],
        );
        speechParts.push(speech);
        inventory.push(inventoryItem(frameIndex, "speech", speech));
      }
      const speech = speechParts.length === 0 ? undefined : speechParts.length === 1
        ? speechParts[0]!
        : requireMeasured(
          await services.media.concatAudio(planAudioConcat({
            inputs: speechParts.map((part) => ({
              artifact: part.artifact,
              probe: part.probe,
            })),
            output: intended(frameIndex, "audio_concat", "audio", context.task_id),
          }), signal, speechParts.every(part=>part.generation_proof)?{frame_index:frameIndex,inputs:speechParts.map(part=>({artifact:part.artifact,proof:part.generation_proof!}))}:undefined),
          context.task_id,
          ["audio"],
          intended(frameIndex, "audio_concat", "audio", context.task_id),
        );
      if (speechParts.length > 1) {
        inventory.push({ ...inventoryItem(frameIndex, "speech_concat", speech!), generation_inputs: speechParts.map(part => part.artifact) });
      }
      if (!services.composition?.materialize) throw Error("Original source materialization service is unavailable");
      const source = await services.composition.materialize({ task_id: context.task_id, pipeline_id: "asset-based", context, kind: scene.asset.kind, source: { kind: "task-resource", ref: scene.asset.resource } }, signal);
      const materialized = requireMaterialized({ artifact: source.artifact, path: source.path, size: source.size, probe: source.probe }, context.task_id, source.artifact);
      inventory.push({ ...inventoryItem(frameIndex, "materialized", materialized), source_receipt: source.source_receipt });

      let visual: AssetBasedPublishedArtifact = materialized;
      if (strategy.kind === "animate") {
        const { use_narration_audio_as_driving_audio, ...providerParameters } =
          strategy.parameters;
        if (use_narration_audio_as_driving_audio === true && !speech) throw Error("Animation requires its original driving audio");
        const reference = strategy.reference === "previous_tail" ? tailFrame?.artifact ?? materialized.artifact : materialized.artifact;
        const driving = use_narration_audio_as_driving_audio === true ? speech!.artifact : null;
        const animationOutput = intended(frameIndex, "animated", "video", context.task_id);
        visual = requireMeasured(
          await services.assets.animate({
            driving_audio: driving,
            ...(speech?.generation_proof?{driving_audio_proof:speech.generation_proof}:{}),
            ...(strategy.reference==="previous_tail"&&tailFrame ? (tailFrame.generation_proof?{reference_proof:tailFrame.generation_proof}:{}) : {reference_source_receipt:source.source_receipt}),
            duration_seconds: duration,
            frame_index: frameIndex,
            height: plan.output.height,
            output: animationOutput,
            parameters: providerParameters as JsonObject,
            prompt: compileStylePrompt(storyboard.frames[frameIndex]!.image_prompt ?? (context.production_source_context ? (context.production_source_context as unknown as AssetBasedContextV1).scenes[frameIndex]!.narrations.join(" ") : scene.narrations.join(" ")),context.resolved_style_plan,plan.shots[frameIndex]!.id),
            reference,
            selection: strategy.selection,
            task_id: context.task_id,
            width: plan.output.width,
          }, signal, runtime),
          context.task_id,
          ["video"],
        );
        inventory.push({ ...inventoryItem(frameIndex, "animated", visual), generation_inputs: [reference, ...(driving ? [driving] : [])] });
      }

      const next = plan.strategies[frameIndex + 1];
      const needsTail = strategy.kind === "animate" || next?.kind === "animate" && next.reference === "previous_tail";
      tailFrame = null;
      if (needsTail && visual.artifact.kind === "video") {
        const tailOutput = intended(frameIndex, "tail", "image", context.task_id);
        const tail = requirePublished(
          await services.assets.extractTailFrame({
            frame_index: frameIndex,
            output: tailOutput,
            task_id: context.task_id,
            video: visual.artifact,
            ...(visual.generation_proof?{video_proof:visual.generation_proof}:{}),
            ...(visual===materialized?{video_source_receipt:source.source_receipt}:{}),
          }, signal),
          context.task_id,
          ["image"],
          tailOutput,
        );
        tailFrame = tail;
        inventory.push({ ...inventoryItem(frameIndex, "tail", tail), generation_inputs: [visual.artifact] });
      }
      totalDuration += duration;
      const sourceFrame = storyboard.frames[frameIndex]!;
      frames.push({
        ...sourceFrame,
        audio_path: speech?.path ?? null,
        duration,
        image_path: visual.artifact.kind === "image" ? visual.path : null,
        media_type: visual.artifact.kind === "image" ? "image" : "video",
        video_path: visual.artifact.kind === "video" ? visual.path : null,
        video_segment_path: null,
      });
      throwIfCancelled(signal);
    }
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw error === assetBasedProductionFailure
      ? error
      : assetBasedProductionFailure;
  }
  const music = await materializePipelineMusic(context, "asset-based", services.composition, signal);
  if (music) inventory.push(music);
  inventory.push(...await materializePipelineEffects(context, "asset-based", services.composition, signal));
  const producedStoryboard = storyboardSchema.parse({
    ...storyboard,
    frames,
    total_duration: totalDuration,
  });
  const parsed = assetBasedContextSchema.safeParse({
    ...context,
    ...(continuity_results.length?{continuity_results}:{}),
    inventory,
    progress: {
      ...context.progress,
      completed_work: context.progress.completed_work + 1,
    },
    storyboard: producedStoryboard,
    tail_frame: tailFrame?.artifact??null,
  });
  if (!parsed.success) throw assetBasedPlanningStateFailure;
  return deepFreezeAssetBased(parsed.data);
}

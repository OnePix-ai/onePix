import {selectImageGenerationSize} from "@onepix/model-ports";
import {productionNarrationEnabled} from "../../production-plan.js";
import {canonicalCreationValue, compileStylePrompt} from "@onepix/application";
import {continuityWorkflowProjection,continuityVisualProjection,continuityVoicePin,continuitySpeechProjection} from "../../continuity-inputs.js";
import { materializePipelineEffects, selectedEffectSources } from "../../pipeline-effects.js";
import { materializePipelineMusic } from "../../pipeline-music.js";
import { standardAuthoringPlan } from "../authoring-plan.js";
import type {
  JsonObject,
  PipelineStepRuntime,
} from "@onepix/application";
import {
  artifactRefSchema,
  creationContinuityInvariantGuidance,
  type ArtifactRef,
  type ResourceRef,
  type StoryboardFrame,
} from "@onepix/domain";
import {
  normalizedProbeSchema,
  type NormalizedProbe,
} from "@onepix/media";
import {
  opaqueExternalTaskRefSchema,
  parseSpeechRequest,
  workflowSubmissionSchema,
} from "@onepix/model-ports";
import { z } from "zod";

import {
  cancellationError,
  isCancellation,
} from "../../cancellation.js";
import {
  standardArtifactInventoryItemSchema,
  standardContextSchema,
  type StandardContextV1,
} from "../contracts.js";
import {
  parseStandardCapabilityResolution,
  parseStandardCapabilityResolveRequest,
  type StandardCapabilityDescriptor,
  type StandardCapabilityResolveRequest,
} from "../descriptors.js";
import { StandardProgress } from "../progress.js";
import { orderedMapBounded } from "../scheduler.js";
import {
  standardMeasuredPublishedArtifactSchema,
  standardPublishedArtifactSchema,
  type StandardAssetPort,
  type StandardPublishedArtifact,
  type StandardServices,
  type StandardWorkflowPublishedArtifact,
} from "../services.js";
import {
  parseStandardInitializedContext,
  parseStandardProducedContext,
  standardFrameOperationToken,
  standardPlanningStateFailure,
  type StandardInitializedContext,
  type StandardSetupContext,
} from "./state.js";

const frameProductionFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Standard frame production failed",
  retryable: false,
});

const workflowPublishedArtifactSchema = standardPublishedArtifactSchema.extend({
  probe: normalizedProbeSchema.nullable(),
}).strict();

type InventoryItem = StandardContextV1["inventory"][number];

interface MeasuredArtifact extends StandardPublishedArtifact {
  readonly probe: NormalizedProbe;
}

interface CompletedFrame {
  readonly frame: StoryboardFrame;
  readonly inventory: readonly InventoryItem[];
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

function parseOrFail<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw frameProductionFailure;
  return parsed.data;
}

function requireOwnedArtifact(
  value: unknown,
  taskId: string,
  kinds: readonly ArtifactRef["kind"][],
): ArtifactRef {
  const parsed = artifactRefSchema.safeParse(value);
  if (!parsed.success) throw frameProductionFailure;
  const artifact = parsed.data;
  if (artifact.task_id !== taskId || !kinds.includes(artifact.kind)) {
    throw frameProductionFailure;
  }
  return artifact;
}

function parsePublished(
  value: unknown,
  taskId: string,
  kinds: readonly ArtifactRef["kind"][],
): StandardPublishedArtifact {
  const published = parseOrFail(standardPublishedArtifactSchema, value);
  requireOwnedArtifact(published.artifact, taskId, kinds);
  return published;
}

function parseMeasured(
  value: unknown,
  taskId: string,
  kinds: readonly ArtifactRef["kind"][],
): MeasuredArtifact {
  const published = parseOrFail(
    standardMeasuredPublishedArtifactSchema,
    value,
  );
  requireOwnedArtifact(published.artifact, taskId, kinds);
  return published;
}

function parseWorkflowPublished(
  value: unknown,
  taskId: string,
  kinds: readonly ArtifactRef["kind"][],
): StandardWorkflowPublishedArtifact {
  const published = parseOrFail(workflowPublishedArtifactSchema, value);
  requireOwnedArtifact(published.artifact, taskId, kinds);
  return published;
}

function inventoryItem(
  frameIndex: number,
  operation: InventoryItem["operation"],
  published: StandardPublishedArtifact,
): InventoryItem {
  return parseOrFail(standardArtifactInventoryItemSchema, {
    artifact: published.artifact,
    frame_index: frameIndex,
    operation,
    path: published.path,
    size_bytes: published.size,
    ...(published.style_receipt ? { style_receipt: published.style_receipt } : {}),
    ...("probe" in published && published.probe ? { probe: published.probe } : {}),
  });
}

function correlationId(
  frameIndex: number,
  operation: "image" | "speech" | "video",
): string {
  return `correlation_${standardFrameOperationToken(frameIndex, operation)}`;
}

function visualSelection(
  context: StandardSetupContext,
): StandardCapabilityResolveRequest["selection"] {
  const visual = context.input.visual;
  if ("mode" in visual) throw frameProductionFailure;
  return {
    model_id: visual.model_id,
    profile_id: visual.profile_id,
    provider_id: visual.provider_id,
    ...("workflow_id" in visual && visual.workflow_id !== undefined
      ? { workflow_id: visual.workflow_id }
      : {}),
  };
}

async function resolveCapability(
  requestValue: unknown,
  services: StandardServices,
  signal: AbortSignal,
): Promise<StandardCapabilityDescriptor> {
  const request = parseStandardCapabilityResolveRequest(requestValue);
  const result = await services.capabilities.resolve(request, signal);
  try {
    return parseStandardCapabilityResolution(request, result);
  } catch {
    throw frameProductionFailure;
  }
}

async function resolveCapabilities(context: StandardInitializedContext, services: StandardServices, signal: AbortSignal) {
  const plan = standardAuthoringPlan(context);
  const speechSelection = context.input.speech?.selection;
  const speech = plan.shots.some(shot=>productionNarrationEnabled(context.production_plan,shot.id,plan.narration)) ? await resolveCapability({ media_kind: "audio", registry_identity: speechSelection?.workflow_id ?? null, selection: speechSelection }, services, signal) : undefined;
  const speeches:(StandardCapabilityDescriptor|undefined)[]=[],voiceOutcomes:import("@onepix/application").ContinuityGenerationOutcome[]=[];
  for(const shot of plan.shots){
    if(!productionNarrationEnabled(context.production_plan,shot.id,plan.narration)){speeches.push(undefined);continue;}
    const pin=plan.narration?continuityVoicePin(context,shot.id):undefined;
    let descriptor=speech;
    if(pin){
      descriptor=canonicalCreationValue(pin.selection)===canonicalCreationValue(speech?.selection)?speech:await resolveCapability({media_kind:"audio",registry_identity:pin.selection.workflow_id??null,selection:pin.selection},services,signal);
      if(!descriptor)throw frameProductionFailure;
      const projected=continuitySpeechProjection(context,shot.id,descriptor);voiceOutcomes.push(...projected.outcomes);
      if(!projected.speech)descriptor=speech;
    }
    speeches.push(descriptor);
  }
  const visuals: (StandardCapabilityDescriptor | undefined)[] = [];
  for (const shot of plan.shots) {
    if (shot.source || shot.source_artifact || shot.source_work || shot.visual_kind === "graphic") { visuals.push(undefined); continue; }
    const selection = shot.selection ?? visualSelection(context);
    const descriptor = await resolveCapability({ media_kind: shot.visual_kind, registry_identity: selection?.workflow_id ?? null, selection }, services, signal);
    const size = shot.video_size;
    if (size && (descriptor.execution !== "direct" ||
        !descriptor.direct_video?.output_sizes.some(candidate => candidate.width === size.width && candidate.height === size.height))) {
      throw new TypeError("standard_video_size_unsupported");
    }
    if (descriptor.execution === "direct" && descriptor.media_kind === "video" &&
        descriptor.input_roles?.some(role => role === "driving_audio_left" || role === "driving_audio_right")) {
      throw new TypeError("standard_dual_driving_requires_short_drama");
    }
    visuals.push(descriptor);
  }
  return { speech, speeches, voiceOutcomes, visuals };
}

function isRunningHubWorkflow(
  descriptor: StandardCapabilityDescriptor | undefined,
): boolean {
  return (
    descriptor?.execution === "workflow" &&
    descriptor.adapter.id === "runninghub" &&
    descriptor.runninghub_eligible
  );
}

async function collectWorkflow(
  key: string,
  request: Parameters<StandardAssetPort["submitWorkflow"]>[0],
  descriptor: Extract<StandardCapabilityDescriptor, { readonly execution: "workflow" }>,
  services: StandardServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
): Promise<StandardWorkflowPublishedArtifact> {
  const saved = runtime.externalTaskRef(key);
  let externalRef = saved === undefined
    ? undefined
    : parseOrFail(opaqueExternalTaskRefSchema, saved);
  let requiresRegistration = false;

  if (externalRef === undefined) {
    const submission = parseOrFail(
      workflowSubmissionSchema,
      await services.assets.submitWorkflow(request, signal),
    );
    if (
      submission.adapter.id !== descriptor.adapter.id ||
      submission.adapter.version !== descriptor.adapter.version
    ) {
      throw frameProductionFailure;
    }
    externalRef = submission.external_task_ref;
    requiresRegistration = true;
  }

  try {
    if (requiresRegistration) {
      await runtime.registerExternalTaskRef(key, externalRef);
    }
    return parseWorkflowPublished(
      await services.assets.collectWorkflow({
        external_task_ref: externalRef,
        request,
      }, signal),
      runtime.taskId,
      [descriptor.media_kind],
    );
  } catch (error) {
    if (isCancellation(error, signal) && descriptor.supports_cancel) {
      await services.assets.cancelWorkflow({
        external_task_ref: externalRef,
        request,
      }, AbortSignal.timeout(5_000)).catch(() => undefined);
    }
    throw error;
  }
}

async function speechForFrame(
  context: StandardSetupContext,
  frame: StoryboardFrame,
  descriptor: StandardCapabilityDescriptor,
  services: StandardServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
): Promise<MeasuredArtifact> {
  const shot=standardAuthoringPlan(context).shots[frame.index]!,projected=continuitySpeechProjection(context,shot.id,descriptor);
  const speech=projected.speech??context.input.speech;
  if (descriptor.selection === null || !speech) throw frameProductionFailure;
  if (descriptor.execution === "workflow") {
    const request: Parameters<StandardAssetPort["submitWorkflow"]>[0] = Object.freeze({
      artifacts: [],
      correlation_id: correlationId(frame.index, "speech"),
      parameters: {
        format: "wav",
        frame_index: frame.index,
        operation: "speech",
        speed: speech.speed,
        text: frame.narration,
        voice_id: speech.voice_id,
      },
      resources: speech.reference_audio === null
        ? []
        : [speech.reference_audio],
      selection: descriptor.selection,
      task_id: context.task_id,
    });
    const published = await collectWorkflow(
      `frame.${frame.index}.speech`,
      request,
      descriptor,
      services,
      signal,
      runtime,
    );
    if (published.probe === null) throw frameProductionFailure;
    return { ...published, probe: published.probe };
  }

  const request = parseSpeechRequest({
    budget: {
      max_duration_seconds: 3_600,
      max_text_characters: 20_000,
    },
    correlation_id: correlationId(frame.index, "speech"),
    format: "wav",
    ...(speech.reference_audio === null
      ? {}
      : { reference_audio: speech.reference_audio }),
    speed: speech.speed,
    task_id: context.task_id,
    text: frame.narration,
    voice: speech.voice_id,
  });
  return parseMeasured(
    await services.assets.synthesizeSpeech({
      ...request,
      selection: descriptor.selection,
    }, signal),
    context.task_id,
    ["audio"],
  );
}

async function visualForFrame(
  context: StandardSetupContext,
  frame: StoryboardFrame,
  descriptor: StandardCapabilityDescriptor,
  services: StandardServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
): Promise<StandardPublishedArtifact> {
  const kind = frame.media_type;
  if (kind === null || frame.image_prompt === null) {
    throw standardPlanningStateFailure;
  }
  const plan = standardAuthoringPlan(context);
  const shot = plan.shots[frame.index]!;
  const stylePlan = context.resolved_style_plan;
  // Apply shared invariants after model prompt rewriting, to every real provider route.
  const invariants=context.production_plan?creationContinuityInvariantGuidance(context.production_plan.document,shot.id):"";
  const mediaPrompt = [compileStylePrompt(frame.image_prompt, stylePlan, shot.id),invariants].filter(Boolean).join("\n\n");
  const finish = async <T extends StandardPublishedArtifact>(published: T, request_kind: "image" | "video" | "workflow", request: unknown): Promise<T> => {
    if (!stylePlan?.shots.find(row => row.shot_id === shot.id)?.guidance) return published;
    if (!services.composition?.recordStyleExecution) throw Error("Style generation execution evidence owner is missing");
    const style_receipt = await services.composition.recordStyleExecution({ task_id: context.task_id, shot_id: shot.id, plan_digest: stylePlan.digest, request_kind, request, artifact: published.artifact,publication:{path:published.path,size:published.size} }, signal);
    return { ...published, style_receipt };
  };
  const workflowContinuity=descriptor.execution==="workflow"?continuityWorkflowProjection(context,shot.id,descriptor.reference_inputs):undefined;
  const continuity=descriptor.execution==="workflow"?{inputs:[],outcomes:workflowContinuity!.outcomes}:continuityVisualProjection(context,shot.id,descriptor.media_kind==="image"?(descriptor.input_roles??[]).filter(role=>role==="reference_image"):descriptor.input_roles??[]);
  const parameters: JsonObject = {
    ...context.template.default_parameters,
    ...(context.input.template_params ?? {}),
    frame_index: frame.index,
  };

  if (descriptor.execution === "workflow") {
    const key = `frame.${frame.index}.${kind}`;
    const authoredSize = kind === "image" ? shot.image_size : undefined;
    // An existing workflow ref must be collected using its original request.
    const useAuthoredSize = authoredSize !== undefined &&
      (authoredSize.width !== plan.output.width || authoredSize.height !== plan.output.height) &&
      runtime.externalTaskRef(key) === undefined;
    const { width, height } = useAuthoredSize ? authoredSize : plan.output;
    const request: Parameters<StandardAssetPort["submitWorkflow"]>[0] = Object.freeze({
      artifacts: workflowContinuity!.artifacts,
      correlation_id: correlationId(frame.index, kind),
      parameters: {
        ...parameters,
        height,
        operation: kind,
        prompt: mediaPrompt,
        width,
      },
      resources: workflowContinuity!.resources,
      selection: descriptor.selection,
      task_id: context.task_id,
    });
    return finish(await collectWorkflow(
      useAuthoredSize ? `${key}.authored-size` : key,
      request,
      descriptor,
      services,
      signal,
      runtime,
    ), "workflow", request);
  }

  if (descriptor.selection === null) throw frameProductionFailure;
  const requestValue = {
    correlation_id: correlationId(frame.index, kind),
    height: plan.output.height,
    inputs: continuity.inputs,
    parameters: {},
    prompt: mediaPrompt,
    selection: descriptor.selection,
    task_id: context.task_id,
    width: plan.output.width,
  };
  if (kind === "image") {
    const request: Parameters<StandardAssetPort["generateImage"]>[0] =
      Object.freeze({...requestValue,...selectImageGenerationSize({width:requestValue.width,height:requestValue.height},descriptor.image_configuration,shot.image_size),inputs:continuity.inputs.filter((input):input is {kind:"reference_image";resource:import("@onepix/domain").ResourceRef}=>input.kind==="reference_image")});
    return finish(parsePublished(
      await services.assets.generateImage(request, signal),
      context.task_id,
      ["image"],
    ), "image", request);
  }
  const request: Parameters<StandardAssetPort["generateVideo"]>[0] =
    Object.freeze({
      ...requestValue,
      ...shot.video_size,
      ...(context.input.authoring?.output || context.input.authoring?.shots?.[frame.index]?.duration_frames !== undefined ||
          shot.source_in_frame ? { minimum_duration_seconds: ((shot.source_in_frame ?? 0) + shot.duration_frames) *
            plan.output.fps.denominator / plan.output.fps.numerator } : {}),
    });
  return finish(parseMeasured(
    await services.assets.generateVideo(request, signal),
    context.task_id,
    ["video"],
  ), "video", request);
}

async function completeUnit(
  progress: StandardProgress,
  runtime: PipelineStepRuntime,
): Promise<void> {
  await runtime.emitProgress(progress.complete());
}

async function produceFrame(
  context: StandardInitializedContext, frame: StoryboardFrame,
  descriptors: { readonly speech: StandardCapabilityDescriptor | undefined; readonly speeches:readonly (StandardCapabilityDescriptor|undefined)[]; readonly visuals: readonly (StandardCapabilityDescriptor | undefined)[] },
  services: StandardServices, signal: AbortSignal, runtime: PipelineStepRuntime, progress: StandardProgress,
): Promise<CompletedFrame> {
  const plan = standardAuthoringPlan(context), shot = plan.shots[frame.index]!;
  const speechDescriptor=descriptors.speeches[frame.index];
  const speech = speechDescriptor ? await speechForFrame(context, frame, speechDescriptor, services, signal, runtime) : undefined;
  if (speech) await completeUnit(progress, runtime);
  let visual: StandardPublishedArtifact;
  let sourceReceipt: ResourceRef | undefined;
  if (shot.source || shot.source_artifact || shot.source_work) {
    if (!services.composition?.materialize || shot.visual_kind === "graphic") throw Error("Original source materialization service is unavailable");
    const materialized = await services.composition.materialize({ task_id: context.task_id, pipeline_id: "standard", context, kind: shot.visual_kind, source: shot.source ? { kind: "task-resource", ref: shot.source } : shot.source_work ? {kind:"creation-work",original:shot.source_work,target:{role:"visual",shot_id:shot.id}} : { kind: "specialized-output", artifact: shot.source_artifact! } }, signal);
    sourceReceipt = materialized.source_receipt;
    visual = shot.visual_kind === "video" ? parseMeasured({ artifact: materialized.artifact, path: materialized.path, size: materialized.size, probe: materialized.probe }, context.task_id, ["video"]) : parsePublished({ artifact: materialized.artifact, path: materialized.path, size: materialized.size }, context.task_id, ["image"]);
  } else if (shot.visual_kind === "graphic") {
    if (!services.assets.publishGraphic) throw Error("Deterministic graphic source service is unavailable");
    visual = parsePublished(await services.assets.publishGraphic({ task_id: context.task_id, frame_index: frame.index, width: plan.output.width, height: plan.output.height }, signal), context.task_id, ["image"]);
  } else {
    const descriptor = descriptors.visuals[frame.index];
    if (!descriptor) throw frameProductionFailure;
    visual = await visualForFrame(context, frame, descriptor, services, signal, runtime);
  }
  await completeUnit(progress, runtime);
  const duration = shot.duration_frames * plan.output.fps.denominator / plan.output.fps.numerator;
  return {
    frame: { ...frame, audio_path: speech?.path ?? null, composed_image_path: shot.visual_kind === "graphic" ? visual.path : null,
      duration, image_path: shot.visual_kind === "image" ? visual.path : null, video_path: shot.visual_kind === "video" ? visual.path : null, video_segment_path: null },
    inventory: [...(speech ? [inventoryItem(frame.index, "speech", speech)] : []), { ...inventoryItem(frame.index, shot.visual_kind === "graphic" ? "composed" : "visual", visual), ...(sourceReceipt ? { source_receipt: sourceReceipt } : {}) }],
  };
}

export async function produceAssets(
  contextValue: StandardContextV1,
  services: StandardServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
): Promise<StandardContextV1> {
  try {
    const context = parseStandardInitializedContext(contextValue, runtime);
    const descriptors = await resolveCapabilities(context, services, signal);
    // Resolve every required role before the first provider effect, even with concurrent shots.
    const continuity_results=[...descriptors.voiceOutcomes,...standardAuthoringPlan(context).shots.flatMap((shot,index)=>{const descriptor=descriptors.visuals[index];return descriptor?.execution==="workflow"?continuityWorkflowProjection(context,shot.id,descriptor.reference_inputs).outcomes:descriptor?continuityVisualProjection(context,shot.id,descriptor.media_kind==="image"?(descriptor.input_roles??[]).filter(role=>role==="reference_image"):descriptor.input_roles??[]).outcomes:[];})];
    const totalWork = context.storyboard.frames.length + standardAuthoringPlan(context).shots.filter(shot=>productionNarrationEnabled(context.production_plan,shot.id,standardAuthoringPlan(context).narration)).length + Number(context.input.bgm.mode !== "none") + selectedEffectSources(context.input.authoring).length;
    const progress = new StandardProgress(totalWork);
    const limit =
      descriptors.speeches.some(isRunningHubWorkflow) ||
      descriptors.visuals.some(isRunningHubWorkflow)
        ? context.input.execution.runninghub_concurrency
        : 1;
    const completed = await orderedMapBounded(
      context.storyboard.frames,
      limit,
      (frame, _index, workerSignal) => produceFrame(
        context,
        frame,
        descriptors,
        services,
        workerSignal,
        runtime,
        progress,
      ),
      { onComplete: () => undefined, signal },
    );
    const frames = completed.map(({ frame }) => frame);
    const inventory = completed.flatMap(({ inventory: items }) => items);
    const music = await materializePipelineMusic(context, "standard", services.composition, signal);
    if (music) { inventory.push(music); await completeUnit(progress, runtime); }
    for (const effect of await materializePipelineEffects(context, "standard", services.composition, signal)) { inventory.push(effect); await completeUnit(progress, runtime); }
    const storyboard = {
      ...context.storyboard,
      frames,
      total_duration: frames.reduce(
        (total, frame) => total + frame.duration,
        0,
      ),
    };
    const parsed = standardContextSchema.safeParse({
      ...context,
      ...(continuity_results.length?{continuity_results}:{}),
      inventory,
      progress: { completed_work: totalWork, total_work: totalWork },
      storyboard,
    });
    if (!parsed.success) throw frameProductionFailure;
    return deepFreeze(
      parseStandardProducedContext(parsed.data, runtime, frameProductionFailure),
    );
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw error;
  }
}

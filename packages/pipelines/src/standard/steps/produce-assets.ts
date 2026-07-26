import type {
  JsonObject,
  PipelineStepRuntime,
} from "@onepix/application";
import {
  artifactRefSchema,
  type ArtifactRef,
  type RelativeArtifactPath,
  type ResourceRef,
  type StoryboardFrame,
} from "@onepix/domain";
import {
  imageSummarySchema,
  m3Limits,
  normalizedProbeSchema,
  planSegment,
  type NormalizedProbe,
} from "@onepix/media";
import {
  imageGenerationRequestSchema,
  opaqueExternalTaskRefSchema,
  parseSpeechRequest,
  videoGenerationRequestSchema,
  workflowSubmissionSchema,
  workflowSubmitRequestSchema,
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
  type StandardPublishedArtifact,
  type StandardRenderedArtifact,
  type StandardServices,
  type StandardStaticPublicationRequest,
  type StandardWorkflowPublishedArtifact,
} from "../services.js";
import {
  parseStandardSetupContext,
  standardPlanningStateFailure,
  type StandardSetupContext,
} from "./state.js";

const frameProductionFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Standard frame production failed",
  retryable: false,
});

const renderedArtifactSchema = standardPublishedArtifactSchema.extend({
  image_summary: imageSummarySchema,
}).strict();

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

function parseRendered(
  value: unknown,
  taskId: string,
): StandardRenderedArtifact {
  const published = parseOrFail(renderedArtifactSchema, value);
  requireOwnedArtifact(published.artifact, taskId, ["image"]);
  if (published.image_summary.sha256 !== published.artifact.digest) {
    throw frameProductionFailure;
  }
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
  });
}

function operationToken(frameIndex: number, operation: string): string {
  const operationCode = {
    image: "im",
    render: "re",
    segment: "sg",
    speech: "sp",
    video: "vi",
  }[operation];
  if (operationCode === undefined) throw frameProductionFailure;
  return `${frameIndex.toString(36).padStart(24, "0")}${operationCode}`;
}

function correlationId(frameIndex: number, operation: string): string {
  return `correlation_${operationToken(frameIndex, operation)}`;
}

function segmentArtifact(
  frameIndex: number,
  taskId: StandardContextV1["task_id"],
) {
  return {
    id: `art_${operationToken(frameIndex, "segment")}`,
    kind: "video" as const,
    schema_version: 1 as const,
    task_id: taskId,
  };
}

function parseProductionContext(
  value: unknown,
  runtime: PipelineStepRuntime,
): StandardSetupContext & { readonly storyboard: NonNullable<StandardContextV1["storyboard"]> } {
  const context = parseStandardSetupContext(value);
  const storyboard = context.storyboard;
  if (
    storyboard === null ||
    context.task_id !== runtime.taskId ||
    storyboard.config.task_id !== runtime.taskId ||
    storyboard.frames.length !== context.narrations.length ||
    context.inventory.length !== 0
  ) {
    throw standardPlanningStateFailure;
  }
  for (const [index, frame] of storyboard.frames.entries()) {
    if (
      frame.index !== index ||
      frame.narration !== context.narrations[index] ||
      frame.image_prompt !== context.visual_prompts[index]
    ) {
      throw standardPlanningStateFailure;
    }
  }
  return { ...context, storyboard };
}

function visualSelection(
  context: StandardSetupContext,
): StandardCapabilityResolveRequest["selection"] {
  const visual = context.input.visual;
  if (!("provider_id" in visual)) return null;
  return {
    model_id: visual.model_id,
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

async function resolveCapabilities(
  context: StandardSetupContext,
  services: StandardServices,
  signal: AbortSignal,
): Promise<{
  readonly speech: StandardCapabilityDescriptor;
  readonly visual: StandardCapabilityDescriptor | undefined;
}> {
  const speechSelection = context.input.speech.mode === "workflow"
    ? context.input.speech.selection
    : null;
  const speech = await resolveCapability({
    media_kind: "audio",
    registry_identity: speechSelection?.workflow_id ?? null,
    selection: speechSelection,
  }, services, signal);

  if (context.template_category === "static") {
    return { speech, visual: undefined };
  }

  const selection = visualSelection(context);
  const registryIdentity = selection?.workflow_id ??
    (selection === null ? context.template.media_workflow : null);
  const visual = await resolveCapability({
    media_kind: context.template_category,
    registry_identity: registryIdentity,
    selection,
  }, services, signal);
  return { speech, visual };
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

function renderResourceGrants(
  context: StandardSetupContext,
): Readonly<Record<string, ResourceRef>> {
  const grants: Record<string, ResourceRef> = {};
  if (
    context.input.speech.reference_audio !== null &&
    context.template.compatible_resource_fields.includes("reference_audio")
  ) {
    grants.reference_audio = context.input.speech.reference_audio;
  }
  return grants;
}

function renderRequest(
  context: StandardSetupContext,
  frame: StoryboardFrame,
  visualPath: RelativeArtifactPath | undefined,
): StandardStaticPublicationRequest {
  const parameters: JsonObject = {
    ...context.template.default_parameters,
    ...(context.input.template_params ?? {}),
    frame_index: frame.index,
    narration: frame.narration,
    ...(visualPath === undefined ? {} : { visual_path: visualPath }),
  };
  return {
    budget: {
      max_bytes: m3Limits.maxPngBytes,
      max_duration_ms: m3Limits.renderTimeoutMs,
      timeout_ms: m3Limits.renderTimeoutMs,
    },
    bundle: context.template.bundle,
    expected_canvas: context.template.canvas,
    parameters,
    purpose: "frame",
    resource_grants: renderResourceGrants(context),
    task_id: context.task_id,
  };
}

async function collectWorkflow(
  key: string,
  requestValue: unknown,
  descriptor: Extract<StandardCapabilityDescriptor, { readonly execution: "workflow" }>,
  services: StandardServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
): Promise<StandardWorkflowPublishedArtifact> {
  const request = parseOrFail(workflowSubmitRequestSchema, requestValue);
  const saved = runtime.externalTaskRef(key);
  let externalRef = saved === undefined
    ? undefined
    : parseOrFail(opaqueExternalTaskRefSchema, saved);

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
    await runtime.registerExternalTaskRef(key, externalRef);
  }

  try {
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
  if (descriptor.execution === "workflow") {
    const request = workflowSubmitRequestSchema.parse({
      artifacts: [],
      correlation_id: correlationId(frame.index, "speech"),
      parameters: {
        format: "wav",
        frame_index: frame.index,
        operation: "speech",
        speed: context.input.speech.speed,
        text: frame.narration,
        voice_id: context.input.speech.voice_id,
      },
      resources: context.input.speech.reference_audio === null
        ? []
        : [context.input.speech.reference_audio],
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
    ...(context.input.speech.reference_audio === null
      ? {}
      : { reference_audio: context.input.speech.reference_audio }),
    speed: context.input.speech.speed,
    task_id: context.task_id,
    text: frame.narration,
    voice: context.input.speech.voice_id,
  });
  return parseMeasured(
    await services.assets.synthesizeSpeech(request, signal),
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
  const kind = context.template_category;
  if (kind === "static" || frame.image_prompt === null) {
    throw standardPlanningStateFailure;
  }
  const parameters: JsonObject = {
    ...context.template.default_parameters,
    ...(context.input.template_params ?? {}),
    frame_index: frame.index,
  };

  if (descriptor.execution === "workflow") {
    const request = workflowSubmitRequestSchema.parse({
      artifacts: [],
      correlation_id: correlationId(frame.index, kind),
      parameters: {
        ...parameters,
        height: context.template.canvas.height,
        operation: kind,
        prompt: frame.image_prompt,
        width: context.template.canvas.width,
      },
      resources: [],
      selection: descriptor.selection,
      task_id: context.task_id,
    });
    return collectWorkflow(
      `frame.${frame.index}.${kind}`,
      request,
      descriptor,
      services,
      signal,
      runtime,
    );
  }

  if (descriptor.selection === null) throw frameProductionFailure;
  const requestValue = {
    correlation_id: correlationId(frame.index, kind),
    height: context.template.canvas.height,
    parameters,
    prompt: frame.image_prompt,
    selection: descriptor.selection,
    task_id: context.task_id,
    width: context.template.canvas.width,
  };
  if (kind === "image") {
    const request = imageGenerationRequestSchema.parse(requestValue);
    return parsePublished(
      await services.assets.generateImage(request, signal),
      context.task_id,
      ["image"],
    );
  }
  const request = videoGenerationRequestSchema.parse(requestValue);
  return parseMeasured(
    await services.assets.generateVideo(request, signal),
    context.task_id,
    ["video"],
  );
}

async function completeUnit(
  progress: StandardProgress,
  runtime: PipelineStepRuntime,
): Promise<void> {
  await runtime.emitProgress(progress.complete());
}

async function produceFrame(
  context: StandardSetupContext & {
    readonly storyboard: NonNullable<StandardContextV1["storyboard"]>;
  },
  frame: StoryboardFrame,
  descriptors: {
    readonly speech: StandardCapabilityDescriptor;
    readonly visual: StandardCapabilityDescriptor | undefined;
  },
  services: StandardServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
  progress: StandardProgress,
): Promise<CompletedFrame> {
  const speech = await speechForFrame(
    context,
    frame,
    descriptors.speech,
    services,
    signal,
    runtime,
  );
  await completeUnit(progress, runtime);

  let visual: StandardPublishedArtifact | undefined;
  if (context.template_category !== "static") {
    if (descriptors.visual === undefined) throw standardPlanningStateFailure;
    visual = await visualForFrame(
      context,
      frame,
      descriptors.visual,
      services,
      signal,
      runtime,
    );
    await completeUnit(progress, runtime);
  }

  const request = renderRequest(context, frame, visual?.path);
  const composed = parseRendered(
    context.template_category === "static"
      ? await services.assets.publishStatic(request, signal)
      : await services.assets.render(request, signal),
    context.task_id,
  );
  await completeUnit(progress, runtime);

  const segmentVisual = context.template_category === "video"
    ? visual?.artifact
    : composed.artifact;
  const segment = parseMeasured(
    await services.media.segment(planSegment({
      duration: speech.probe.format.duration,
      output: segmentArtifact(frame.index, context.task_id),
      speech: speech.artifact,
      ...(segmentVisual === undefined ? {} : { visual: segmentVisual }),
    }), signal),
    context.task_id,
    ["video"],
  );
  await completeUnit(progress, runtime);

  const completedFrame: StoryboardFrame = {
    ...frame,
    audio_path: speech.path,
    composed_image_path: composed.path,
    duration: segment.probe.format.duration,
    image_path: context.template_category === "image"
      ? visual?.path ?? null
      : null,
    video_path: context.template_category === "video"
      ? visual?.path ?? null
      : null,
    video_segment_path: segment.path,
  };
  const inventory = [
    inventoryItem(frame.index, "speech", speech),
    ...(visual === undefined
      ? []
      : [inventoryItem(frame.index, "visual", visual)]),
    inventoryItem(frame.index, "composed", composed),
    inventoryItem(frame.index, "segment", segment),
  ];
  await completeUnit(progress, runtime);
  return { frame: completedFrame, inventory };
}

export async function produceAssets(
  contextValue: StandardContextV1,
  services: StandardServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
): Promise<StandardContextV1> {
  try {
    const context = parseProductionContext(contextValue, runtime);
    const descriptors = await resolveCapabilities(context, services, signal);
    const dynamic = context.template_category !== "static";
    const totalWork = context.storyboard.frames.length * (dynamic ? 5 : 4);
    const progress = new StandardProgress(totalWork);
    const limit =
      isRunningHubWorkflow(descriptors.speech) ||
      isRunningHubWorkflow(descriptors.visual)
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
      inventory,
      progress: { completed_work: totalWork, total_work: totalWork },
      storyboard,
    });
    if (!parsed.success) throw frameProductionFailure;
    return deepFreeze(parsed.data);
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw error;
  }
}

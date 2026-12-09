import type { ProductionPhasePort } from "@onepix/application";
import type { FullPipelineCompositionPort } from "../full-pipeline-composition.js";
import type { Clock, RenderUseCaseRequest } from "@onepix/application";
import {
  artifactRefSchema,
  resourceRefSchema,
  relativeArtifactPathSchema,
  type ArtifactRef,
  type RelativeArtifactPath,
  type ResourceRef,
  type Storyboard,
  type TaskId,
  type TaskMetadata,
  type TemplateBundleRef,
} from "@onepix/domain";
import {
  normalizedProbeSchema,
  type ImageSummary,
  type MediaJob,
  type NormalizedProbe,
} from "@onepix/media";
import type {
  ImageGenerationRequest,
  SpeechSynthesisRequest,
  VideoGenerationRequest,
  WorkflowSubmission,
  WorkflowSubmitRequest,
} from "@onepix/model-ports";
import { z } from "zod";

import type {
  StandardCapabilityResolveRequest,
  StandardCapabilityDescriptor,
  StandardTemplateDescriptor,
} from "./descriptors.js";

type StandardSelectedCapability = NonNullable<
  StandardCapabilityDescriptor["selection"]
>;
type StandardImageGenerationRequest = Omit<
  ImageGenerationRequest,
  "selection"
> & { readonly selection: StandardSelectedCapability };
type StandardVideoGenerationRequest = Omit<
  VideoGenerationRequest,
  "selection"
> & { readonly selection: StandardSelectedCapability };
type StandardWorkflowSubmitRequest = Omit<
  WorkflowSubmitRequest,
  "selection"
> & { readonly selection: StandardSelectedCapability };
type StandardSpeechSynthesisRequest = SpeechSynthesisRequest & {
  readonly selection?: StandardSelectedCapability;
};

export interface StandardNarrationPlanRequest {
  readonly task_id: TaskId;
  readonly max_words: number;
  readonly min_words: number;
  readonly n_scenes: number;
  readonly source_text: string;
  readonly selection: StandardSelectedCapability;
}

export interface StandardTitlePlanRequest {
  readonly task_id: TaskId;
  readonly narrations: readonly string[];
  readonly source_text: string;
  readonly strategy: "automatic" | "characterized-llm";
  readonly selection: StandardSelectedCapability;
}

export interface StandardVisualPromptPlanRequest {
  readonly style_guidance?: readonly { readonly shot_id: string; readonly guidance: string }[];
  readonly visual_intents?: readonly { readonly shot_id: string; readonly intent: string }[];
  readonly task_id: TaskId;
  readonly category: "image" | "video";
  readonly max_words: number;
  readonly min_words: number;
  readonly narrations: readonly string[];
  readonly source_text: string;
  readonly selection: StandardSelectedCapability;
}

export interface StandardContentPort {
  narrations(
    request: StandardNarrationPlanRequest,
    signal: AbortSignal,
  ): Promise<unknown>;
  title(
    request: StandardTitlePlanRequest,
    signal: AbortSignal,
  ): Promise<unknown>;
  visualPrompts(
    request: StandardVisualPromptPlanRequest,
    signal: AbortSignal,
  ): Promise<unknown>;
}

export interface StandardWorkspacePort {
  prepare(taskId: TaskId, signal: AbortSignal): Promise<void>;
}

export interface StandardTemplatePort {
  describe(
    bundle: TemplateBundleRef,
    signal: AbortSignal,
  ): Promise<StandardTemplateDescriptor>;
}

export interface StandardCapabilityPort {
  resolve(
    request: StandardCapabilityResolveRequest,
    signal: AbortSignal,
  ): Promise<unknown>;
}

export interface StandardPublishedArtifact {
  readonly last_frame?: ArtifactRef | undefined;
  readonly style_receipt?: ResourceRef | undefined;
  readonly artifact: ArtifactRef;
  readonly path: RelativeArtifactPath;
  readonly size: number;
}

export interface StandardMeasuredPublishedArtifact
  extends StandardPublishedArtifact {
  readonly probe: NormalizedProbe;
}

export interface StandardRenderedArtifact extends StandardPublishedArtifact {
  readonly image_summary: ImageSummary;
}

export interface StandardWorkflowPublishedArtifact
  extends StandardPublishedArtifact {
  readonly probe: NormalizedProbe | null;
}

export interface StandardStaticPublicationRequest
  extends Omit<RenderUseCaseRequest, "purpose"> {
  readonly purpose: "frame";
}

export interface StandardWorkflowCollectRequest {
  readonly external_task_ref: WorkflowSubmission["external_task_ref"];
  readonly request: StandardWorkflowSubmitRequest;
}

export interface StandardWorkflowCancelRequest {
  readonly external_task_ref: WorkflowSubmission["external_task_ref"];
  readonly request: StandardWorkflowSubmitRequest;
}

export interface StandardAssetPort {
  publishGraphic?(request: { readonly task_id: string; readonly frame_index: number; readonly width: number; readonly height: number }, signal: AbortSignal): Promise<StandardPublishedArtifact>;
  synthesizeSpeech(
    request: StandardSpeechSynthesisRequest,
    signal: AbortSignal,
  ): Promise<StandardMeasuredPublishedArtifact>;
  generateImage(
    request: StandardImageGenerationRequest,
    signal: AbortSignal,
  ): Promise<StandardPublishedArtifact>;
  generateVideo(
    request: StandardVideoGenerationRequest,
    signal: AbortSignal,
    options?: { readonly dimensions: "provider" },
  ): Promise<StandardMeasuredPublishedArtifact>;
  publishStatic(
    request: StandardStaticPublicationRequest,
    signal: AbortSignal,
  ): Promise<StandardRenderedArtifact>;
  render(
    request: RenderUseCaseRequest,
    signal: AbortSignal,
  ): Promise<StandardRenderedArtifact>;
  submitWorkflow(
    request: StandardWorkflowSubmitRequest,
    signal: AbortSignal,
  ): Promise<WorkflowSubmission>;
  collectWorkflow(
    request: StandardWorkflowCollectRequest,
    signal: AbortSignal,
  ): Promise<StandardWorkflowPublishedArtifact>;
  cancelWorkflow(
    request: StandardWorkflowCancelRequest,
    signal: AbortSignal,
  ): Promise<void>;
}

type SegmentJob = Extract<MediaJob, { readonly kind: "segment" }>;
type ConcatJob = Extract<MediaJob, { readonly kind: "concat" }>;
type BgmJob = Extract<MediaJob, { readonly kind: "mixBgm" }>;

export interface StandardMediaPort {
  segment(
    job: SegmentJob,
    signal: AbortSignal,
  ): Promise<StandardMeasuredPublishedArtifact>;
  concat(
    job: ConcatJob,
    signal: AbortSignal,
  ): Promise<StandardMeasuredPublishedArtifact>;
  mixBgm(
    job: BgmJob,
    signal: AbortSignal,
  ): Promise<StandardMeasuredPublishedArtifact>;
  probe(
    media: ArtifactRef | ResourceRef,
    signal: AbortSignal,
  ): Promise<NormalizedProbe>;
}

export interface StandardPersistencePort {
  saveMetadata(
    taskId: TaskId,
    value: TaskMetadata,
    signal: AbortSignal,
  ): Promise<void>;
  saveStoryboard(
    taskId: TaskId,
    value: Storyboard,
    signal: AbortSignal,
  ): Promise<void>;
}

export interface StandardServices {
  readonly productionPhase?: ProductionPhasePort;
  readonly composition?: FullPipelineCompositionPort;
  readonly assets: StandardAssetPort;
  readonly capabilities: StandardCapabilityPort;
  readonly clock: Clock;
  readonly content: StandardContentPort;
  readonly media: StandardMediaPort;
  readonly persistence: StandardPersistencePort;
  readonly templates: StandardTemplatePort;
  readonly workspace: StandardWorkspacePort;
}

export interface StandardPlanningRuntime {
  readonly clock: Clock;
  readonly taskId: TaskId;
}

export const standardPublishedArtifactSchema = z.object({
  last_frame: artifactRefSchema.refine(value => value.kind === "image").optional(),
  style_receipt: resourceRefSchema.optional(),
  artifact: artifactRefSchema,
  path: relativeArtifactPathSchema,
  size: z.number().int().min(0),
}).strict();

export const standardMeasuredPublishedArtifactSchema =
  standardPublishedArtifactSchema.extend({
    probe: normalizedProbeSchema,
  }).strict();

export function parsePublishedArtifact(
  value: unknown,
): StandardPublishedArtifact {
  return standardPublishedArtifactSchema.parse(value);
}

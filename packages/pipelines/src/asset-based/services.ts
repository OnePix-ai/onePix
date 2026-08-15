import type {
  AssetBasedInputV2,
  Clock,
  JsonObject,
  PipelineStepRuntime,
} from "@onepix/application";
import type {
  ArtifactRef,
  RelativeArtifactPath,
  ResourceRef,
  Storyboard,
  TaskId,
  TaskMetadata,
  TemplateBundleRef,
} from "@onepix/domain";
import type { IntendedArtifact, MediaJob, NormalizedProbe } from "@onepix/media";
import type {
  SpeechSynthesisRequest,
  VisionAnalysisRequest,
  VisionAnalysisResult,
} from "@onepix/model-ports";

import type { AssetBasedTemplateDescriptor } from "./descriptors.js";

export interface AssetBasedScriptPlanAsset {
  readonly asset_id: string;
  readonly description: string;
  readonly display_name: string;
  readonly kind: "image" | "video";
}

export interface AssetBasedScriptPlanRequest {
  readonly assets: readonly AssetBasedScriptPlanAsset[];
  readonly intent: string;
  readonly target_duration_seconds: number;
  readonly task_id: TaskId;
  readonly text_selection: AssetBasedInputV2["text_selection"];
  readonly title: string;
}

export interface AssetBasedSpeechSynthesisRequest
  extends Omit<SpeechSynthesisRequest, "selection"> {
  readonly selection: AssetBasedInputV2["speech"]["selection"];
  readonly workflow_key: string;
}

export interface AssetBasedContentPort {
  script(
    request: AssetBasedScriptPlanRequest,
    signal: AbortSignal,
  ): Promise<unknown>;
}

export interface AssetBasedContentServices {
  readonly content: AssetBasedContentPort;
}

export interface AssetBasedAnalysisPort {
  analyze(
    request: Omit<VisionAnalysisRequest, "selection"> & {
      readonly selection: AssetBasedInputV2["analysis_selection"];
    },
    signal: AbortSignal,
  ): Promise<VisionAnalysisResult | unknown>;
}

export interface AssetBasedWorkspacePort {
  prepare(taskId: TaskId, signal: AbortSignal): Promise<void>;
}

export interface AssetBasedTemplatePort {
  describe(
    bundle: TemplateBundleRef,
    signal: AbortSignal,
  ): Promise<AssetBasedTemplateDescriptor | unknown>;
}

export interface AssetBasedPlanningServices {
  readonly analysis: AssetBasedAnalysisPort;
  readonly templates: AssetBasedTemplatePort;
  readonly workspace: AssetBasedWorkspacePort;
}

export interface AssetBasedPlanningRuntime {
  readonly clock: Clock;
  readonly taskId: TaskId;
}

export interface AssetBasedPublishedArtifact {
  readonly artifact: ArtifactRef;
  readonly path: RelativeArtifactPath;
  readonly size: number;
}

export interface AssetBasedMeasuredPublishedArtifact
  extends AssetBasedPublishedArtifact {
  readonly probe: NormalizedProbe;
}

export interface AssetBasedMaterializedVisual
  extends AssetBasedPublishedArtifact {
  readonly probe: NormalizedProbe | null;
}

export interface AssetBasedMaterializeVisualRequest {
  readonly frame_index: number;
  readonly kind: "image" | "video";
  readonly output: IntendedArtifact;
  readonly resource: ResourceRef;
  readonly task_id: TaskId;
}

export interface AssetBasedAnimationRequest {
  readonly driving_audio: ArtifactRef | null;
  readonly duration_seconds: number;
  readonly frame_index: number;
  readonly height: number;
  readonly output: IntendedArtifact;
  readonly parameters: JsonObject;
  readonly prompt: string;
  readonly reference: ArtifactRef;
  readonly selection: Extract<
    AssetBasedInputV2["animation"],
    { readonly mode: "provider" }
  >["selection"];
  readonly task_id: TaskId;
  readonly width: number;
}

export interface AssetBasedComposeSceneRequest {
  readonly duration_ms: number;
  readonly frame_index: number;
  readonly narration: string;
  readonly output: IntendedArtifact;
  readonly parameters: JsonObject;
  readonly speech: ArtifactRef;
  readonly task_id: TaskId;
  readonly template: AssetBasedTemplateDescriptor;
  readonly video_fps: number;
  readonly visual: ArtifactRef;
}

export interface AssetBasedTailFrameRequest {
  readonly frame_index: number;
  readonly output: IntendedArtifact;
  readonly task_id: TaskId;
  readonly video: ArtifactRef;
}

export interface AssetBasedAssetPort {
  synthesizeSpeech(
    request: AssetBasedSpeechSynthesisRequest,
    signal: AbortSignal,
    runtime?: PipelineStepRuntime,
  ): Promise<AssetBasedMeasuredPublishedArtifact>;
  materializeVisual(
    request: AssetBasedMaterializeVisualRequest,
    signal: AbortSignal,
  ): Promise<AssetBasedMaterializedVisual>;
  animate(
    request: AssetBasedAnimationRequest,
    signal: AbortSignal,
    runtime?: PipelineStepRuntime,
  ): Promise<AssetBasedMeasuredPublishedArtifact>;
  composeScene(
    request: AssetBasedComposeSceneRequest,
    signal: AbortSignal,
  ): Promise<AssetBasedMeasuredPublishedArtifact>;
  extractTailFrame(
    request: AssetBasedTailFrameRequest,
    signal: AbortSignal,
  ): Promise<AssetBasedPublishedArtifact>;
}

export interface AssetBasedMediaPort {
  concatAudio(
    job: Extract<MediaJob, { readonly kind: "concatAudio" }>,
    signal: AbortSignal,
  ): Promise<AssetBasedMeasuredPublishedArtifact>;
  concat(
    job: Extract<MediaJob, { readonly kind: "concat" }>,
    signal: AbortSignal,
  ): Promise<AssetBasedMeasuredPublishedArtifact>;
  mixBgm(
    job: Extract<MediaJob, { readonly kind: "mixBgm" }>,
    signal: AbortSignal,
  ): Promise<AssetBasedMeasuredPublishedArtifact>;
  probe(
    media: ArtifactRef | ResourceRef,
    signal: AbortSignal,
  ): Promise<NormalizedProbe>;
}

export interface AssetBasedProductionServices {
  readonly assets: AssetBasedAssetPort;
  readonly media: Pick<AssetBasedMediaPort, "concatAudio">;
}

export interface AssetBasedPostProductionServices {
  readonly media: Pick<AssetBasedMediaPort, "concat" | "mixBgm" | "probe">;
}

export interface AssetBasedPersistencePort {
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

export interface AssetBasedFinalizationServices {
  readonly persistence: AssetBasedPersistencePort;
}

export interface AssetBasedServices {
  readonly analysis: AssetBasedAnalysisPort;
  readonly assets: AssetBasedAssetPort;
  readonly clock: Clock;
  readonly content: AssetBasedContentPort;
  readonly media: AssetBasedMediaPort;
  readonly persistence: AssetBasedPersistencePort;
  readonly templates: AssetBasedTemplatePort;
  readonly workspace: AssetBasedWorkspacePort;
}

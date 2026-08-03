import type { Clock } from "@onepix/application";
import type { TaskId, TemplateBundleRef } from "@onepix/domain";
import type {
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
  readonly title: string;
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
    request: VisionAnalysisRequest,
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

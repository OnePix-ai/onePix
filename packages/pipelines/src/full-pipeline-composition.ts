import {z} from "zod";
import {artifactRefSchema,resourceRefSchema,relativeArtifactPathSchema} from "@onepix/domain";
import type { ArtifactRef, VideoCreationDocumentV2, RelativeArtifactPath, ResourceRef, ResourceRevisionRef, TaskId } from "@onepix/domain";
import type { NormalizedProbe } from "@onepix/media";
import type { FinalProductionTimingV1, JsonObject } from "@onepix/application";
export const pipelineCompositionThumbnailSchema=z.object({artifact:artifactRefSchema.refine(ref=>ref.kind==="image"),path:relativeArtifactPathSchema,size:z.number().int().safe().positive(),receipt_ref:resourceRefSchema}).strict().refine(value=>value.artifact.task_id===value.receipt_ref.task_id,"pipeline_thumbnail_task_mismatch");
/** Original full pipeline invokes this within its current run, never another coordinator task. */
export interface FullPipelineCompositionRequest {
  readonly phase?: "storyboard";
  readonly feedback_derivation?:import("@onepix/application").PhaseFeedbackStoryboardProof;
  readonly task_id: TaskId;
  readonly pipeline_id: "standard" | "asset-based" | "short-drama";
  readonly context: unknown;
  readonly document: VideoCreationDocumentV2;
}
export interface FullPipelineCompositionPublication {
  readonly thumbnail?:{readonly artifact:ArtifactRef;readonly path:RelativeArtifactPath;readonly size:number;readonly receipt_ref:ResourceRef};
  readonly style_effects?:import("@onepix/application").StyleLocalEffectsReport;
  readonly artifact: ArtifactRef;
  readonly path: RelativeArtifactPath;
  readonly size: number;
  readonly probe: NormalizedProbe;
  readonly owner_id: string;
  readonly receipt_ref: ResourceRef;
  readonly work_ref: ResourceRef;
}
export interface FullPipelineCompositionPort {
  /** Read-only original-source measurement; the host owns the retained receipt and new-work authority. */
  resolveFinalTiming?(request: { readonly task_id: string; readonly pipeline_id: "standard"; readonly context: JsonObject }, signal: AbortSignal): Promise<FinalProductionTimingV1 | undefined>;
  recordStyleExecution?(request: { readonly task_id: TaskId; readonly shot_id: string; readonly plan_digest: string; readonly request_kind: "image" | "video" | "workflow"; readonly request: unknown; readonly artifact: ArtifactRef;readonly publication:{readonly path:RelativeArtifactPath;readonly size:number} }, signal: AbortSignal): Promise<ResourceRef>;
  resolveStylePlan?(request: { readonly task_id: TaskId; readonly pipeline_id: "standard" | "asset-based"; readonly context: unknown; readonly shots: readonly { readonly id: string; readonly kind: "image" | "video" | "graphic"; readonly existing: boolean; readonly locked: boolean; readonly visual_motion?: import("@onepix/domain").VideoCreationDocumentV2["shots"][number]["visual_motion"] }[] }, signal: AbortSignal): Promise<import("@onepix/application").ResolvedStylePlanV1>;
  prepare?(taskId: TaskId, signal: AbortSignal): Promise<{ readonly style: ResourceRevisionRef; readonly recipes?: readonly { readonly target_shot_id: string | null; readonly recipe: NonNullable<VideoCreationDocumentV2["shots"][number]["recipe"]> }[] }>;
  materialize?(request: FullPipelineMaterializeRequest, signal: AbortSignal): Promise<FullPipelineMaterializedSource>;
  /** Read the original terminal owner and receipt; this must never admit or render. */
  verifyPublication?(request: Omit<FullPipelineCompositionRequest, "context"> & { readonly publication: FullPipelineCompositionPublication }, signal: AbortSignal): Promise<void>;
  compose(request: FullPipelineCompositionRequest, signal: AbortSignal): Promise<FullPipelineCompositionPublication>;
}

export interface FullPipelineMaterializeRequest {
  readonly feedback_derivation?:import("@onepix/application").PhaseFeedbackStoryboardProof;
  readonly production_plan?:import("@onepix/application").ProductionPlan;
  readonly phase?: "storyboard" | "production";
  readonly task_id: TaskId; readonly pipeline_id: "standard" | "asset-based"; readonly context: unknown;
  readonly kind: "image" | "video" | "audio";
  readonly source: { readonly kind: "task-resource"; readonly ref: ResourceRef } | { readonly kind: "specialized-output"; readonly artifact: ArtifactRef } | import("@onepix/application").CreationArtifactSourceSelection | import("@onepix/application").CreationWorkSourceSelector;
}
export interface FullPipelineMaterializedSource {
  readonly artifact: ArtifactRef; readonly path: RelativeArtifactPath; readonly size: number;
  readonly probe: NormalizedProbe | null; readonly source_receipt: ResourceRef; readonly generation_resource?: ResourceRef;
}

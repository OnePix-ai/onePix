import type { ArtifactRef, CreationDocumentV1, RelativeArtifactPath, ResourceRef, ResourceRevisionRef, TaskId } from "@onepix/domain";
import type { NormalizedProbe } from "@onepix/media";
/** Original full pipeline invokes this within its current run, never another coordinator task. */
export interface FullPipelineCompositionRequest {
  readonly phase?: "storyboard";
  readonly feedback_derivation?:import("@onepix/application").PhaseFeedbackStoryboardProof;
  readonly task_id: TaskId;
  readonly pipeline_id: "standard" | "asset-based";
  readonly context: unknown;
  readonly document: CreationDocumentV1;
}
export interface FullPipelineCompositionPublication {
  readonly artifact: ArtifactRef;
  readonly path: RelativeArtifactPath;
  readonly size: number;
  readonly probe: NormalizedProbe;
  readonly owner_id: string;
  readonly receipt_ref: ResourceRef;
  readonly work_ref: ResourceRef;
}
export interface FullPipelineCompositionPort {
  prepare?(taskId: TaskId, signal: AbortSignal): Promise<{ readonly style: ResourceRevisionRef; readonly recipes?: readonly { readonly target_shot_id: string | null; readonly recipe: NonNullable<CreationDocumentV1["shots"][number]["recipe"]> }[] }>;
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

import type { ArtifactRef, PreviewRef, ResourceRef, TaskId } from "@onepix/domain";

export interface RenderUseCaseRequest {
  readonly bundle: {
    readonly digest: string;
    readonly id: string;
    readonly version: string;
  };
  readonly expected_canvas: {
    readonly height: number;
    readonly width: number;
  };
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly purpose: "frame" | "preview";
  readonly resource_grants: Readonly<Record<string, ResourceRef>>;
  readonly task_id: TaskId;
}

export interface MediaUseCaseRequest {
  readonly source: ResourceRef;
  readonly task_id: TaskId;
}

export interface SpeechUseCaseRequest {
  readonly reference_audio?: ResourceRef;
  readonly task_id: TaskId;
  readonly text: string;
}

export interface RenderUseCasePort {
  render(input: RenderUseCaseRequest, signal: AbortSignal): Promise<PreviewRef>;
}

export interface MediaUseCasePort {
  process(input: MediaUseCaseRequest, signal: AbortSignal): Promise<ArtifactRef>;
}

export interface SpeechUseCasePort {
  synthesize(input: SpeechUseCaseRequest, signal: AbortSignal): Promise<ArtifactRef>;
}

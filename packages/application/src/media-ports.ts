import type {
  ArtifactRef,
  PreviewRef,
  ResourceRef,
  TaskId,
  TemplateBundleRef,
} from "@onepix/domain";

import type { JsonObject } from "./ports.js";

export interface MediaUseCaseBudget {
  readonly max_bytes: number;
  readonly max_duration_ms: number;
  readonly timeout_ms: number;
}

export interface MediaProcessOptions {
  readonly format: "mp3" | "mp4" | "png" | "wav" | "webm";
  readonly operation: "normalize" | "thumbnail" | "transcode";
}

export interface SpeechSynthesisOptions {
  readonly format: "mp3" | "wav";
  readonly speed: number;
  readonly voice_id: string;
}

export interface RenderUseCaseRequest {
  /** Implementations must enforce these limits before atomic publication. */
  readonly budget: MediaUseCaseBudget;
  readonly bundle: TemplateBundleRef;
  readonly expected_canvas: {
    readonly height: number;
    readonly width: number;
  };
  readonly parameters: JsonObject;
  /** Named string parameters measured by the trusted render host after layout. */
  readonly measure_text?: readonly string[] | undefined;
  readonly purpose: "frame" | "preview";
  readonly resource_grants: Readonly<Record<string, ArtifactRef | ResourceRef>>;
  readonly task_id: TaskId;
}

export interface MediaUseCaseRequest {
  /** Implementations must enforce these limits before atomic publication. */
  readonly budget: MediaUseCaseBudget;
  readonly options: MediaProcessOptions;
  readonly source: ResourceRef;
  readonly task_id: TaskId;
}

export interface SpeechUseCaseRequest {
  /** Implementations must enforce these limits before atomic publication. */
  readonly budget: MediaUseCaseBudget;
  readonly options: SpeechSynthesisOptions;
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

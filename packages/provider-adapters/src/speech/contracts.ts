import type {
  GenerationArtifactRef,
  SpeechBudget,
  SpeechFormat,
  SpeechSynthesisResult,
} from "@onepix/model-ports";

export interface DirectSpeechAudioFinalizerPort {
  finalize(
    input: {
      readonly budget: SpeechBudget;
      readonly bytes: Uint8Array;
      readonly correlation_id: string;
      readonly requested_format: SpeechFormat;
      readonly source_audio_format: "auto" | "pcm-s16le-24000-mono";
      readonly task_id: string;
    },
    signal: AbortSignal,
  ): Promise<{
    readonly artifact: SpeechSynthesisResult["artifact"];
    readonly channels: number;
    readonly duration_seconds: number;
    readonly format: SpeechFormat;
    readonly sample_rate: number;
  }>;
}

export type DirectSpeechAudioFinalizationFailureKind =
  | "input-invalid"
  | "output-candidate-invalid"
  | "output-duration-invalid"
  | "output-integrity-invalid"
  | "output-invalid"
  | "output-probe-output-invalid"
  | "output-probe-process-invalid"
  | "output-probe-invalid"
  | "output-spec-invalid"
  | "process-failed"
  | "storage-failed"
  | "timeout";

export class DirectSpeechAudioFinalizationError extends Error {
  readonly kind: DirectSpeechAudioFinalizationFailureKind;

  constructor(kind: DirectSpeechAudioFinalizationFailureKind) {
    super("Direct Speech audio finalization failed");
    this.name = "DirectSpeechAudioFinalizationError";
    this.kind = kind;
    Object.freeze(this);
  }
}

export interface DirectSpeechAudioRetrieverPort {
  retrieve(
    input: {
      readonly correlation_id: string;
      readonly source: string;
      readonly task_id: string;
    },
    signal: AbortSignal,
  ): Promise<{
    readonly bytes: Uint8Array;
    readonly mime_type: "audio/mpeg";
  }>;
}

export type DirectSpeechAudioRetrievalFailureKind =
  | "input-invalid"
  | "integrity"
  | "policy-denied"
  | "timeout";

export class DirectSpeechAudioRetrievalError extends Error {
  readonly kind: DirectSpeechAudioRetrievalFailureKind;
  readonly target_host?: string;

  constructor(kind: DirectSpeechAudioRetrievalFailureKind, targetHost?: string) {
    super("Direct Speech audio retrieval failed");
    this.name = "DirectSpeechAudioRetrievalError";
    this.kind = kind;
    if (targetHost !== undefined) this.target_host = targetHost;
    Object.freeze(this);
  }
}

export interface WorkflowSpeechArtifactFinalizerPort {
  finalize(
    input: {
      readonly artifact: GenerationArtifactRef;
      readonly budget: SpeechBudget;
      readonly correlation_id: string;
      readonly format: SpeechFormat;
      readonly task_id: string;
    },
    signal: AbortSignal,
  ): Promise<{
    readonly artifact: SpeechSynthesisResult["artifact"];
    readonly channels: number;
    readonly duration_seconds: number;
    readonly format: SpeechFormat;
    readonly sample_rate: number;
  }>;
}

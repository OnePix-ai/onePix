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

import type {
  GenerationArtifactRef,
  SpeechBudget,
  SpeechFormat,
  SpeechSynthesisResult,
} from "@onepix/model-ports";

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

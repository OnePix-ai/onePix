export {
  assertPublishedAudioArtifact,
  parseSpeechRequest,
  redactSpeechDetail,
  speechBudgetSchema,
  speechDiagnosticSchema,
  speechFormatSchema,
  speechRequestSchema,
  speechSynthesisResultSchema,
  SpeechSynthesisError,
  type SpeechArtifactWriterPort,
  type SpeechBudget,
  type SpeechDiagnostic,
  type SpeechFormat,
  type SpeechSynthesisPort,
  type SpeechSynthesisRequest,
  type SpeechSynthesisResult,
} from "./contracts.js";
export { DeterministicSpeechAdapter } from "./deterministic-adapter.js";
export {
  EdgeSpeechAdapter,
  type NetworkCapability,
  type SpeechTransportPort,
} from "./edge-adapter.js";
export {
  ComfyUiSpeechAdapter,
  type ComfyUiSpeechTransportPort,
  type ExactLocalServiceCapabilityPort,
  type LocalServiceCapability,
  type VerifiedSpeechDownloadPort,
  type VerifiedSpeechProbePort,
} from "./comfyui-adapter.js";

import {
  speechDiagnostic,
  SpeechSynthesisError,
  type SpeechSynthesisPort,
  type SpeechSynthesisRequest,
  type SpeechSynthesisResult,
} from "./contracts.js";

export function createSpeechAdapterSelection(options: {
  readonly comfyui?: SpeechSynthesisPort;
  readonly deterministic: SpeechSynthesisPort;
  readonly edge?: SpeechSynthesisPort;
  readonly selected: "comfyui" | "deterministic" | "edge";
}): SpeechSynthesisPort {
  const selected = options[options.selected];
  if (selected !== undefined) return selected;
  return Object.freeze({
    async synthesize(request: SpeechSynthesisRequest, _signal: AbortSignal): Promise<SpeechSynthesisResult> {
      throw new SpeechSynthesisError(
        speechDiagnostic(
          request,
          { id: options.selected, version: "1" },
          "SPEECH_UNAVAILABLE",
          `${options.selected} speech adapter is unavailable`,
        ),
      );
    },
  });
}

export {
  assertPublishedAudioArtifact,
  parseSpeechOutputMetadata,
  parseSpeechRequest,
  parseSpeechSynthesisResult,
  publishSpeechArtifact,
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
  type SpeechOutputMetadata,
  type SpeechSynthesisPort,
  type SpeechSynthesisRequest,
  type SpeechSynthesisResult,
} from "./contracts.js";
export { DeterministicSpeechAdapter } from "./deterministic-adapter.js";
export {
  EdgeSpeechAdapter,
  EdgeProtocolSpeechTransport,
  EdgeRawProtocolSession,
  isEdgeSpeechLiveEnabled,
  type EdgeProtocolSessionPort,
  type EdgeRawProtocolFramePort,
  type NetworkCapability,
  type SpeechRetryClock,
  type SpeechTransportRequest,
  type SpeechTransportPort,
  type VerifiedEdgeSpeechProbePort,
} from "./edge-adapter.js";
export {
  voiceCatalogSchema,
  voiceDescriptorSchema,
  voiceIdSchema,
  type VoiceCatalog,
  type VoiceDescriptor,
  type VoiceId,
} from "./voice.js";
export {
  realtimeSpeechAudioChunkSchema,
  realtimeSpeechAudioFormatSchema,
  realtimeSpeechErrorCodeSchema,
  realtimeSpeechEventSchema,
  realtimeSpeechPersistedEventSchema,
  realtimeSpeechSessionConfigSchema,
  realtimeSpeechTurnDetectionSchema,
  type RealtimeSpeechAudioChunk,
  type RealtimeSpeechAudioFormat,
  type RealtimeSpeechErrorCode,
  type RealtimeSpeechEvent,
  type RealtimeSpeechPersistedEvent,
  type RealtimeSpeechPort,
  type RealtimeSpeechSessionConfig,
  type RealtimeSpeechSessionPort,
  type RealtimeSpeechTurnDetection,
} from "./realtime.js";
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

export {speechConfigurationSchema,type SpeechConfiguration} from "./configuration.js";

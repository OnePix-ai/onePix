export {
  DirectTtsAdapter,
  snapshotDirectTtsAdapterDependencies,
  type DirectTtsAdapterDependencies,
} from "./adapter.js";
export {
  directTtsProtocolBindingSchema,
  ttsBindingKey,
  type DirectTtsCredentialPlacement,
  type DirectTtsProtocolBinding,
  type ExistingEdgeTtsBinding,
  type TtsProviderBinding,
} from "./binding.js";
export {
  directTtsProtocolBindingForProfile,
  listTtsProviderBindings,
} from "./catalog.js";
export type { DirectTtsHttpTransport } from "./http.js";
export {
  buildAzureSpeechSsml,
  buildOpenAiSpeechPayload,
} from "./provider-codecs/index.js";
export {
  buildTtsRequest,
  validateTtsRequestAuthority,
  type TtsRequestDeadline,
} from "./request.js";
export {
  decodeTtsResponse,
  MAX_DIRECT_TTS_AUDIO_BYTES,
  snapshotTtsHttpResponseMetadata,
  type DecodedTtsAudio,
} from "./response.js";
export {
  createDirectTtsRegistration,
  type DirectTtsRegistrationOptions,
} from "./registration.js";

import type { SafeProviderProfileV4 } from "@onepix/model-ports";

import {
  directTtsProtocolBindingSchema,
  snapshotTtsBindingProfileIdentity,
  ttsBindingKey,
  type DirectTtsCredentialPlacement,
  type DirectTtsProtocolBinding,
  type ExistingEdgeTtsBinding,
  type TtsProviderBinding,
} from "./binding.js";

const directDefinitions = [
  binding("aliyun-token-plan", "bearer", "/api/v1", { kind: "bearer" }, "fixed-https", ["mp3"], "dashscope-token-plan-binary", "binary", "/services/audio/tts/SpeechSynthesizer", "builtin", "aliyun-token-plan-personal"),
  binding("azure-ai-speech", "api-key", "", { kind: "header-api-key", name: "ocp-apim-subscription-key" }, "resource-https", ["mp3", "wav"], "ssml", "binary", "/cognitiveservices/v1", "remote"),
  binding("chatterbox-local", "none", "/v1", null, "loopback", ["mp3", "wav"], "openai-speech", "binary", "/audio/speech", "validated-id"),
  binding("dashscope", "bearer", "/api/v1", { kind: "bearer" }, "fixed-https", ["mp3"], "dashscope-tts", "json-audio-url", "/services/audio/tts/SpeechSynthesizer", "builtin", "dashscope-media"),
  binding("elevenlabs", "api-key", "/v1", { kind: "header-api-key", name: "xi-api-key" }, "fixed-https", ["mp3", "wav"], "elevenlabs", "binary", "/text-to-speech", "remote"),
  binding("google-gemini-tts", "api-key", "/v1beta", { kind: "header-api-key", name: "x-goog-api-key" }, "fixed-https", ["mp3", "wav"], "gemini-tts", "json-base64", "/interactions", "builtin"),
  binding("minimax-tts", "bearer", "/v1", { kind: "bearer" }, "fixed-https", ["mp3", "wav"], "minimax-t2a", "json-hex", "/t2a_v2", "remote"),
  binding("siliconflow-speech", "bearer", "/v1", { kind: "bearer" }, "fixed-https", ["mp3", "wav"], "openai-speech", "binary", "/audio/speech", "validated-id"),
  binding("xiaomi-mimo-tts", "api-key", "/v1", { kind: "header-api-key", name: "api-key" }, "fixed-https", ["mp3", "wav"], "mimo-audio-chat", "audio-chat-json", "/chat/completions", "builtin"),
] as const;

const directBindings = Object.freeze(directDefinitions.map((definition) =>
  directTtsProtocolBindingSchema.parse(definition)
));
const edgeBinding: ExistingEdgeTtsBinding = deepFreeze({
  formats: ["mp3", "wav"],
  kind: "edge-existing",
  provider_id: "edge-speech",
  template_id: "edge-speech",
  template_version: 1,
  voice_catalog: "builtin",
});
const bindings: readonly TtsProviderBinding[] = Object.freeze([
  ...directBindings,
  edgeBinding,
].sort((left, right) => left.template_id.localeCompare(right.template_id, "en")));
const directBindingsByKey = new Map(directBindings.map((binding) => [
  ttsBindingKey(binding.template_id, binding.template_version),
  binding,
]));

export function listTtsProviderBindings(): readonly TtsProviderBinding[] {
  return bindings;
}

export function directTtsProtocolBindingForProfile(
  profile: Pick<SafeProviderProfileV4, "template_id" | "template_version">,
): DirectTtsProtocolBinding {
  const identity = snapshotTtsBindingProfileIdentity(profile);
  let key: string;
  try {
    key = ttsBindingKey(identity.template_id, identity.template_version);
  } catch {
    throw unknownBinding();
  }
  const binding = directBindingsByKey.get(key);
  if (binding === undefined) throw unknownBinding();
  return binding;
}

function binding(
  providerId: string,
  auth: DirectTtsProtocolBinding["auth"],
  basePath: string,
  credentialPlacement: DirectTtsCredentialPlacement | null,
  endpointPolicy: DirectTtsProtocolBinding["endpoint_policy"],
  formats: DirectTtsProtocolBinding["formats"],
  requestCodec: DirectTtsProtocolBinding["request_codec"],
  responseCodec: DirectTtsProtocolBinding["response_codec"],
  synthesizePath: string,
  voiceCatalog: DirectTtsProtocolBinding["voice_catalog"],
  templateId = providerId,
): DirectTtsProtocolBinding {
  return {
    auth,
    base_path: basePath,
    credential_placement: credentialPlacement,
    endpoint_policy: endpointPolicy,
    formats,
    kind: "direct-http",
    provider_id: providerId,
    redirect_policy: "reject",
    request_codec: requestCodec,
    response_codec: responseCodec,
    stream: false,
    synthesize_path: synthesizePath,
    template_id: templateId,
    template_version: 1,
    voice_catalog: voiceCatalog,
  };
}

function unknownBinding(): TypeError {
  return new TypeError("Unknown direct TTS binding identity");
}

function deepFreeze<Value>(value: Value): Value {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

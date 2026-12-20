import { bailianPartnerVideo, isDashScopeWan3Selection, isHappyWanSelection, type ProviderInvocationScope } from "@onepix/domain";

/** Bailian publishes workspace endpoints for these six regions. Token Plan has its own credential boundary. */
export function bailianWorkspaceRegion(origin: string): string | undefined {
  const match = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.(cn-beijing|ap-southeast-1|ap-northeast-1|eu-central-1|us-east-1|cn-hongkong)\.maas\.aliyuncs\.com$/u.exec(origin);
  return match && !["token-plan", "trial", "coding"].includes(match[1]!) && match[0] === origin ? match[2] : undefined;
}

export function isBailianMediaOrigin(origin: string): boolean {
  return origin === "https://dashscope.aliyuncs.com" || bailianWorkspaceRegion(origin) !== undefined;
}

export function isBailianChatOrigin(origin: string): boolean {
  return isBailianMediaOrigin(origin) || origin === "https://dashscope-intl.aliyuncs.com" || origin === "https://dashscope-us.aliyuncs.com";
}

export function isHappyWanWorkspaceOrigin(origin: string, modelId: string): boolean {
  const region = bailianWorkspaceRegion(origin);
  return region !== undefined && isHappyWanSelection({ provider_id: "dashscope", model_id: modelId }) &&
    (modelId !== "happywan-prime-us" || region === "us-east-1");
}

// Qwen3 limits the Base64 payload to 10 MiB. Every three input bytes
// produce four encoded bytes. Other Flash routes use the local audio cap.
const audioMimeTypes = Object.freeze([
  "audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/webm", "audio/x-wav",
]);
const flashInput = Object.freeze({ maxBytes: 16 * 1024 ** 2, mediaTypes: audioMimeTypes });
const qwen3Input = Object.freeze({
  maxBytes: 10 * 1024 ** 2 / 4 * 3,
  mediaTypes: Object.freeze(audioMimeTypes.filter(type => type !== "audio/mp4")),
});

export function bailianTranscriptionInput(modelId: string) {
  return modelId === "qwen3-asr-flash" ? qwen3Input : flashInput;
}

/** Per-model eligibility shared by runtime registrations, settings and renderer catalogs. */
export function isProviderModelAvailableForScope(
  profile: { readonly provider_id: string; readonly endpoint: { readonly origin: string } },
  modelId: string,
  scope: ProviderInvocationScope,
): boolean {
  if (profile.provider_id === "dashscope") {
    const region = bailianWorkspaceRegion(profile.endpoint.origin);
    const beijing = region === "cn-beijing";
    const singapore = region === "ap-southeast-1";
    if (bailianPartnerVideo({ provider_id: profile.provider_id, model_id: modelId })) return beijing;
    if (modelId.startsWith("cosyvoice-")) return beijing;
    if (modelId === "qwen3-asr-flash") return beijing || singapore || region === "us-east-1";
    if (modelId === "fun-asr-flash-2026-06-15" || /^qwen-audio-3\.[01]-asr-flash$/u.test(modelId)) {
      return beijing || singapore;
    }
    if (/^qwen-audio-3\.[01]-tts-(plus|flash)$/u.test(modelId)) {
      return beijing || singapore || (region === "eu-central-1" && modelId === "qwen-audio-3.1-tts-flash");
    }
  }
  if (isDashScopeWan3Selection({ provider_id: profile.provider_id, model_id: modelId })) {
    return bailianWorkspaceRegion(profile.endpoint.origin) !== undefined;
  }
  if (!isHappyWanSelection({ provider_id: "dashscope", model_id: modelId })) return true;
  if (profile.provider_id === "aliyun-token-plan") {
    return modelId === "happywan" && (scope === "direct" || scope === "agent-interactive");
  }
  if (profile.provider_id === "dashscope") return isHappyWanWorkspaceOrigin(profile.endpoint.origin, modelId);
  return true;
}

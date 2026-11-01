import type { CreationAuthorizationV1 } from "@onepix/domain";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";

const defaultCapabilities: CreationAuthorizationV1["capabilities"] = [
  "creation.compose", "standard", "asset-based", "digital-human", "image-to-video",
  "action-transfer", "audio-transcription", "asset-preparation", "short-drama",
  "series-production", "asset.analysis",
];

export function conversationCapabilities(capabilities = defaultCapabilities): CreationAuthorizationV1["capabilities"] {
  return capabilities.includes("asset.analysis") ? [...capabilities] : [...capabilities, "asset.analysis"];
}

/** Renew former opt-outs on the next explicit user submission, never by background mutation. */
export function requiresConversationDefaults(detail: TaskSessionDetailViewV1): boolean {
  return detail.creation_assets?.publish_global === false ||
    detail.creation_capabilities !== undefined && !detail.creation_capabilities.includes("asset.analysis");
}

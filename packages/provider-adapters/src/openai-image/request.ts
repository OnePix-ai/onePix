import type { CredentialRequest, SafeProviderProfileV4 } from "@onepix/model-ports";

import type { ProviderHttpRequest } from "../http/contracts.js";

export function openAiImageCredential(profile: SafeProviderProfileV4): CredentialRequest {
  if (profile.credential_ref === undefined || profile.credential_kind !== "bearer") {
    throw new TypeError("OpenAI Image requires a bearer credential");
  }
  return {
    credential_ref: profile.credential_ref,
    placements: [{ kind: "bearer" }],
    purpose: {
      authorization: "bearer",
      kind: "provider-http",
      profile_id: profile.profile_id,
      provider_id: profile.provider_id,
    },
  };
}

export function buildOpenAiImageModelsRequest(
  profile: SafeProviderProfileV4,
  remainingMs: number,
  modelId?: string,
): ProviderHttpRequest {
  if (profile.endpoint.kind !== "https" || !Number.isSafeInteger(remainingMs) || remainingMs <= 0) {
    throw new TypeError("OpenAI Image model request is invalid");
  }
  return {
    credential: openAiImageCredential(profile),
    headers: { accept: "application/json" },
    limits: {
      connect_timeout_ms: Math.min(profile.limits.connect_timeout_ms, remainingMs),
      first_byte_timeout_ms: Math.min(profile.limits.first_byte_timeout_ms, remainingMs),
      idle_timeout_ms: Math.min(profile.limits.idle_timeout_ms, remainingMs),
      total_timeout_ms: remainingMs,
    },
    method: "GET",
    operation: "read",
    origin: profile.endpoint.origin,
    path: modelId === undefined ? "/v1/models" : `/v1/models/${encodeURIComponent(modelId)}`,
    proxy: profile.endpoint.proxy,
    redirectPolicy: "reject",
  };
}

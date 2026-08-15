import type { SafeProviderProfileV4 } from "@onepix/model-ports";

import { composeProviderRequestTarget } from "../../http/request-target.js";
import { composeLocalProviderRequestTarget } from
  "../../internal/provider-local-http-authority.js";
import type { LocalProviderCredentialAuthority } from
  "../../internal/provider-local-http-authority.js";
import type { LlmProtocolBinding } from "../binding.js";

export function commonChatTarget(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
): URL {
  return composeLlmTarget(
    binding,
    profile,
    profile.endpoint.origin,
    profileBasePath(binding, profile),
    binding.chat_path,
    "POST",
    "non-idempotent-submit",
  );
}

export function commonModelsTarget(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
): URL {
  if (binding.models_path === null) throw invalidCodecTarget();
  return composeLlmTarget(
    binding,
    profile,
    profile.endpoint.origin,
    profileBasePath(binding, profile),
    binding.models_path,
    "GET",
    "read",
  );
}

function composeLlmTarget(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
  origin: string,
  basePath: string,
  operationPath: string,
  method: "GET" | "POST",
  operation: "non-idempotent-submit" | "read",
): URL {
  if (profile.endpoint.kind !== "local-http") {
    return composeProviderRequestTarget(origin, basePath, operationPath);
  }
  if (
    binding.redirect_policy !== "reject" ||
    (binding.endpoint_policy !== "loopback" &&
      binding.endpoint_policy !== "https-or-loopback")
  ) {
    return composeProviderRequestTarget(origin, basePath, operationPath);
  }
  return composeLocalProviderRequestTarget(
    origin,
    basePath,
    operationPath,
    method,
    operation,
    localCredentialAuthority(binding, profile),
  );
}

function localCredentialAuthority(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
): LocalProviderCredentialAuthority {
  if (binding.auth === "none") {
    if (
      binding.credential_placement !== null ||
      profile.credential_kind !== "none" ||
      profile.credential_ref !== undefined
    ) {
      throw invalidCodecTarget();
    }
    return Object.freeze({ kind: "none" });
  }
  if (
    binding.auth !== "optional-bearer" ||
    binding.credential_placement?.kind !== "bearer" ||
    profile.credential_kind !== "bearer" ||
    profile.credential_required !== false
  ) {
    throw invalidCodecTarget();
  }
  if (profile.credential_ref === undefined) {
    return Object.freeze({ kind: "none" });
  }
  return Object.freeze({
    credential_ref: profile.credential_ref,
    kind: "bearer",
    profile_id: profile.profile_id,
    provider_id: profile.provider_id,
  });
}

export function profileBasePath(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
): string {
  const basePath = profile.config.base_path;
  if (typeof basePath !== "string" || basePath !== binding.base_path) {
    throw invalidCodecTarget();
  }
  return basePath;
}

export function invalidCodecTarget(): TypeError {
  return new TypeError("LLM provider codec target is invalid");
}

import type { SafeProviderProfileV4 } from "@onepix/model-ports";

import { composeProviderRequestTarget } from "../../http/request-target.js";
import type { LlmProtocolBinding } from "../binding.js";

export function commonChatTarget(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
): URL {
  return composeProviderRequestTarget(
    profile.endpoint.origin,
    profileBasePath(binding, profile),
    binding.chat_path,
  );
}

export function commonModelsTarget(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
): URL {
  if (binding.models_path === null) throw invalidCodecTarget();
  return composeProviderRequestTarget(
    profile.endpoint.origin,
    profileBasePath(binding, profile),
    binding.models_path,
  );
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

import type { SafeProviderProfileV4 } from "@onepix/model-ports";

import { assertProfileMatchesTemplate } from "../../catalog/profile-template.js";
import { canonicalProviderJson } from "../../core/canonical-json.js";
import { normalizeOpenAiCompatibleProfile } from "../../openai-compatible/binding.js";
import type { LlmProtocolBinding } from "../binding.js";
import { listLlmProtocolBindings } from "../catalog.js";
import { openAiCompatibleLlmBinding } from "../openai-compatible-binding.js";
import { pinLlmBinding, pinLlmProfile } from "../runtime-snapshot.js";
import { azureOpenAiV1Codec } from "./azure-openai-v1.js";
import { cloudflareOpenAiCodec } from "./cloudflare-openai.js";
import type {
  LlmProviderCodec,
  LlmProviderCodecImplementation,
} from "./contracts.js";
import { openAiChatCodec } from "./openai-chat.js";

export {
  llmProviderCodecIds,
  type LlmProviderCodec,
  type LlmProviderCodecId,
} from "./contracts.js";

export function codecFor(bindingValue: LlmProtocolBinding): LlmProviderCodec {
  try {
    return createCodecFor(bindingValue);
  } catch {
    throw invalidCodec();
  }
}

function createCodecFor(bindingValue: LlmProtocolBinding): LlmProviderCodec {
  const binding = pinLlmBinding(bindingValue);
  const expected = binding.template_id === "openai-compatible"
    ? openAiCompatibleLlmBinding
    : listLlmProtocolBindings().find((candidate) =>
        candidate.template_id === binding.template_id &&
        candidate.template_version === binding.template_version
      );
  if (
    expected === undefined ||
    canonicalProviderJson(expected) !== canonicalProviderJson(binding)
  ) {
    throw invalidCodec();
  }
  let implementation: LlmProviderCodecImplementation;
  switch (binding.codec) {
    case "openai-chat":
      implementation = openAiChatCodec;
      break;
    case "azure-openai-v1":
      implementation = azureOpenAiV1Codec;
      break;
    case "cloudflare-openai":
      implementation = cloudflareOpenAiCodec;
      break;
  }
  return Object.freeze({
    id: implementation.id,
    chatTarget(profileValue: SafeProviderProfileV4): URL {
      try {
        return implementation.chatTarget(
          binding,
          profileForBinding(profileValue, binding),
        );
      } catch {
        throw invalidCodec();
      }
    },
    modelsTarget(profileValue: SafeProviderProfileV4): URL {
      try {
        return implementation.modelsTarget(
          binding,
          profileForBinding(profileValue, binding),
        );
      } catch {
        throw invalidCodec();
      }
    },
  });
}

function profileForBinding(
  profileValue: SafeProviderProfileV4,
  binding: LlmProtocolBinding,
): SafeProviderProfileV4 {
  const pinned = pinLlmProfile(profileValue);
  if (binding.template_id === "openai-compatible") {
    const profile = normalizeOpenAiCompatibleProfile(pinned);
    if (
      profile.template_id !== binding.template_id ||
      profile.template_version !== binding.template_version ||
      (profile.endpoint.kind !== "https" && profile.endpoint.kind !== "local-http")
    ) {
      throw invalidCodec();
    }
    return profile;
  }
  const profile = assertProfileMatchesTemplate(pinned);
  if (
    profile.provider_id !== binding.provider_id ||
    profile.template_id !== binding.template_id ||
    profile.template_version !== binding.template_version
  ) {
    throw invalidCodec();
  }
  return profile;
}

function invalidCodec(): TypeError {
  return new TypeError("LLM provider codec configuration is invalid");
}

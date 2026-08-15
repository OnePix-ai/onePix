import type { SafeProviderProfileV4 } from "@onepix/model-ports";

import { openAiCompatibleLlmBinding } from "../llm/openai-compatible-binding.js";
import {
  pinLlmProfile,
  snapshotLlmData,
} from "../llm/runtime-snapshot.js";

export const OPENAI_COMPATIBLE_BINDING = openAiCompatibleLlmBinding;

const OPENAI_COMPATIBLE_ADAPTER = Object.freeze({
  id: "openai-compatible",
  version: "1.0.0",
});

export function normalizeOpenAiCompatibleProfile(
  profileValue: unknown,
): SafeProviderProfileV4 {
  const profile = pinOpenAiCompatibleProfile(profileValue);
  if (
    profile.adapter.id !== OPENAI_COMPATIBLE_ADAPTER.id ||
    profile.adapter.version !== OPENAI_COMPATIBLE_ADAPTER.version ||
    profile.models.some(({ adapter }) =>
      adapter.id !== OPENAI_COMPATIBLE_ADAPTER.id ||
      adapter.version !== OPENAI_COMPATIBLE_ADAPTER.version
    )
  ) {
    throw new TypeError("OpenAI-compatible profile adapter is invalid");
  }
  const basePath = profile.config.base_path;
  if (basePath !== undefined && basePath !== OPENAI_COMPATIBLE_BINDING.base_path) {
    throw new TypeError("OpenAI-compatible profile base path is invalid");
  }
  if (basePath === OPENAI_COMPATIBLE_BINDING.base_path) return profile;
  return pinLlmProfile({
    ...profile,
    config: {
      ...profile.config,
      base_path: OPENAI_COMPATIBLE_BINDING.base_path,
    },
  });
}

function pinOpenAiCompatibleProfile(profileValue: unknown): SafeProviderProfileV4 {
  try {
    return pinLlmProfile(profileValue);
  } catch {
    const snapshot = snapshotLlmData(profileValue);
    if (
      !isRecord(snapshot) ||
      Object.prototype.hasOwnProperty.call(snapshot, "credential_ref") ||
      Object.prototype.hasOwnProperty.call(snapshot, "credential_required") ||
      snapshot.credential_kind !== "bearer"
    ) {
      throw new TypeError("OpenAI-compatible profile is invalid");
    }
    snapshot.credential_required = false;
    return pinLlmProfile(snapshot);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

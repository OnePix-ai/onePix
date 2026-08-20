import type { SafeProviderProfileV4 } from "@onepix/model-ports";

import type { LlmProtocolBinding } from "../binding.js";

export const llmProviderCodecIds = Object.freeze([
  "openai-chat",
  "azure-openai-v1",
  "cloudflare-openai",
] as const);

export type LlmProviderCodecId = (typeof llmProviderCodecIds)[number];

export interface LlmProviderCodec {
  readonly id: LlmProviderCodecId;
  chatTarget(
    profile: SafeProviderProfileV4,
  ): URL;
  modelsTarget(
    profile: SafeProviderProfileV4,
  ): URL;
}

export interface LlmProviderCodecImplementation {
  readonly id: LlmProviderCodecId;
  chatTarget(
    binding: LlmProtocolBinding,
    profile: SafeProviderProfileV4,
  ): URL;
  modelsTarget(
    binding: LlmProtocolBinding,
    profile: SafeProviderProfileV4,
  ): URL;
}

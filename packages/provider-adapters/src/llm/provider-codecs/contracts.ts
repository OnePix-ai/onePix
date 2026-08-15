import type { SafeProviderProfileV4 } from "@onepix/model-ports";

import type { LlmProtocolBinding } from "../binding.js";

export interface LlmProviderCodec {
  readonly id: LlmProtocolBinding["codec"];
  chatTarget(
    profile: SafeProviderProfileV4,
  ): URL;
  modelsTarget(
    profile: SafeProviderProfileV4,
  ): URL;
}

export interface LlmProviderCodecImplementation {
  readonly id: LlmProtocolBinding["codec"];
  chatTarget(
    binding: LlmProtocolBinding,
    profile: SafeProviderProfileV4,
  ): URL;
  modelsTarget(
    binding: LlmProtocolBinding,
    profile: SafeProviderProfileV4,
  ): URL;
}

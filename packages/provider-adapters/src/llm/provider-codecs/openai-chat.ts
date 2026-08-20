import type { SafeProviderProfileV4 } from "@onepix/model-ports";

import type { LlmProtocolBinding } from "../binding.js";
import {
  commonChatTarget,
  commonModelsTarget,
  invalidCodecTarget,
} from "./common.js";
import type { LlmProviderCodecImplementation } from "./contracts.js";

export const openAiChatCodec: LlmProviderCodecImplementation = Object.freeze({
  id: "openai-chat" as const,
  chatTarget(
    binding: LlmProtocolBinding,
    profile: SafeProviderProfileV4,
  ): URL {
    if (binding.codec !== "openai-chat") throw invalidCodecTarget();
    return commonChatTarget(binding, profile);
  },
  modelsTarget(
    binding: LlmProtocolBinding,
    profile: SafeProviderProfileV4,
  ): URL {
    if (binding.codec !== "openai-chat") throw invalidCodecTarget();
    return commonModelsTarget(binding, profile);
  },
});

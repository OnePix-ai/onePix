import {
  isExactSingleLabelHttpsOrigin,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";

import { providerTemplateById } from "../../catalog/provider-templates.js";
import type { LlmProtocolBinding } from "../binding.js";
import {
  commonChatTarget,
  commonModelsTarget,
  invalidCodecTarget,
} from "./common.js";
import type { LlmProviderCodecImplementation } from "./contracts.js";

export const azureOpenAiV1Codec: LlmProviderCodecImplementation = Object.freeze({
  id: "azure-openai-v1" as const,
  chatTarget(
    binding: LlmProtocolBinding,
    profile: SafeProviderProfileV4,
  ): URL {
    assertAzureAuthority(binding, profile);
    return commonChatTarget(binding, profile);
  },
  modelsTarget(
    binding: LlmProtocolBinding,
    profile: SafeProviderProfileV4,
  ): URL {
    assertAzureAuthority(binding, profile);
    return commonModelsTarget(binding, profile);
  },
});

function assertAzureAuthority(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
): void {
  if (
    binding.codec !== "azure-openai-v1" ||
    binding.auth !== "api-key" ||
    binding.base_path !== "/openai/v1" ||
    binding.chat_path !== "/chat/completions" ||
    binding.endpoint_policy !== "resource-https" ||
    binding.credential_placement?.kind !== "header-api-key" ||
    binding.credential_placement.name !== "api-key" ||
    profile.endpoint.kind !== "https"
  ) {
    throw invalidCodecTarget();
  }
  const template = providerTemplateById(binding.template_id);
  const originField = template.editable_fields.find((field) =>
    field.kind === "origin" &&
    field.name === "origin" &&
    field.endpoint_policy === "single-label-https-suffix"
  );
  if (
    originField?.kind !== "origin" ||
    !isExactSingleLabelHttpsOrigin(
      profile.endpoint.origin,
      originField.hostname_suffixes,
    )
  ) {
    throw invalidCodecTarget();
  }
}

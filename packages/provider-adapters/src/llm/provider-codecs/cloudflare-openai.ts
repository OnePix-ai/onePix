import type { SafeProviderProfileV4 } from "@onepix/model-ports";

import { composeProviderRequestTarget } from "../../http/request-target.js";
import type { LlmProtocolBinding } from "../binding.js";
import {
  invalidCodecTarget,
  profileBasePath,
} from "./common.js";
import type { LlmProviderCodecImplementation } from "./contracts.js";

const directWorkersAiOrigin = "https://api.cloudflare.com";
const closedAccountId = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9])?$/u;

export const cloudflareOpenAiCodec: LlmProviderCodecImplementation = Object.freeze({
  id: "cloudflare-openai" as const,
  chatTarget(
    binding: LlmProtocolBinding,
    profile: SafeProviderProfileV4,
  ): URL {
    assertCloudflareAuthority(binding, profile);
    const accountId = profile.config.account_id;
    if (
      typeof accountId !== "string" ||
      accountId === "replace-with-account-id" ||
      !closedAccountId.test(accountId)
    ) {
      throw invalidCodecTarget();
    }
    return composeProviderRequestTarget(
      directWorkersAiOrigin,
      profileBasePath(binding, profile),
      `/${accountId}${binding.chat_path}`,
    );
  },
  modelsTarget(): URL {
    throw invalidCodecTarget();
  },
});

function assertCloudflareAuthority(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
): void {
  if (
    binding.codec !== "cloudflare-openai" ||
    binding.auth !== "bearer" ||
    binding.base_path !== "/client/v4/accounts" ||
    binding.chat_path !== "/ai/v1/chat/completions" ||
    binding.models_path !== null ||
    binding.endpoint_policy !== "resource-https" ||
    binding.credential_placement?.kind !== "bearer" ||
    profile.endpoint.kind !== "https" ||
    profile.endpoint.origin !== directWorkersAiOrigin
  ) {
    throw invalidCodecTarget();
  }
}

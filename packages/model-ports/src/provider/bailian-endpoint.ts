import { isDashScopeWan3Selection, isHappyWanSelection, type ProviderInvocationScope } from "@onepix/domain";

/** Bailian publishes workspace endpoints for these six regions. Token Plan has its own credential boundary. */
export function bailianWorkspaceRegion(origin: string): string | undefined {
  const match = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.(cn-beijing|ap-southeast-1|ap-northeast-1|eu-central-1|us-east-1|cn-hongkong)\.maas\.aliyuncs\.com$/u.exec(origin);
  return match && !["token-plan", "trial", "coding"].includes(match[1]!) && match[0] === origin ? match[2] : undefined;
}

export function isBailianMediaOrigin(origin: string): boolean {
  return origin === "https://dashscope.aliyuncs.com" || bailianWorkspaceRegion(origin) !== undefined;
}

export function isBailianChatOrigin(origin: string): boolean {
  return isBailianMediaOrigin(origin) || origin === "https://dashscope-intl.aliyuncs.com" || origin === "https://dashscope-us.aliyuncs.com";
}

export function isHappyWanWorkspaceOrigin(origin: string, modelId: string): boolean {
  const region = bailianWorkspaceRegion(origin);
  return region !== undefined && isHappyWanSelection({ provider_id: "dashscope", model_id: modelId }) &&
    (modelId !== "happywan-prime-us" || region === "us-east-1");
}

/** Per-model eligibility shared by runtime registrations, settings and renderer catalogs. */
export function isProviderModelAvailableForScope(
  profile: { readonly provider_id: string; readonly endpoint: { readonly origin: string } },
  modelId: string,
  scope: ProviderInvocationScope,
): boolean {
  if (isDashScopeWan3Selection({ provider_id: profile.provider_id, model_id: modelId })) {
    return bailianWorkspaceRegion(profile.endpoint.origin) !== undefined;
  }
  if (!isHappyWanSelection({ provider_id: "dashscope", model_id: modelId })) return true;
  if (profile.provider_id === "aliyun-token-plan") {
    return modelId === "happywan" && (scope === "direct" || scope === "agent-interactive");
  }
  if (profile.provider_id === "dashscope") return isHappyWanWorkspaceOrigin(profile.endpoint.origin, modelId);
  return true;
}

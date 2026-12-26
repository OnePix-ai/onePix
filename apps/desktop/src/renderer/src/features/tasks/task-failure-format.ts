import { temporaryVideoUploadFailures } from "@onepix/model-ports/temporary-video-upload-failures";
import type { HistoryDetailV1 } from "@onepix/contracts";
import type { OnePixErrorRecord } from "@onepix/domain";
import type { MessageKey } from "../../localization/catalogs.js";
import type { Translate } from "../../localization/core.js";
import type { TaskConversationFailure } from "./task-conversation-turns.js";

const uploadMessages = new Map<string, MessageKey>([
  [temporaryVideoUploadFailures.disabled.detail, "tasks.activity.beacon.disabled"],
  [temporaryVideoUploadFailures["rate-limited"].detail, "tasks.activity.beacon.limited"],
  [temporaryVideoUploadFailures.capacity.detail, "tasks.activity.beacon.capacity"],
  [temporaryVideoUploadFailures.unavailable.detail, "tasks.activity.beacon.unavailable"],
]);

export function formatTaskErrorMessage(message: string, t: Translate): string {
  const key = uploadMessages.get(message);
  return key === undefined ? message : t(key);
}

/** Shared by planning, conversation and task diagnostics. Only public issue codes are rendered. */
export function providerConfigurationMessages(reason: unknown): { reason: MessageKey; action: MessageKey } | undefined {
  switch (reason) {
    case "provider_target_invalid":
      return { reason: "taskSession.failure.reason.targetInvalid", action: "taskSession.failure.action.checkTarget" };
    case "provider_proxy_invalid":
      return { reason: "taskSession.failure.reason.proxyInvalid", action: "taskSession.failure.action.checkProxy" };
    case "provider_target_dns_rejected":
      return { reason: "taskSession.failure.reason.targetDnsRejected", action: "taskSession.failure.action.checkTargetDns" };
    case "provider_proxy_dns_rejected":
      return { reason: "taskSession.failure.reason.proxyDnsRejected", action: "taskSession.failure.action.checkProxyDns" };
    case "provider_endpoint_rejected":
      return { reason: "taskSession.failure.reason.endpointRejected", action: "taskSession.failure.action.checkConnectionSettings" };
    case "provider_connection_configuration_invalid":
      return { reason: "taskSession.failure.reason.connectionConfigurationInvalid", action: "taskSession.failure.action.checkConnectionSettings" };
    case "provider_credential_unavailable":
      return { reason: "taskSession.failure.reason.credentialUnavailable", action: "taskSession.failure.action.checkProvider" };
    default: return undefined;
  }
}

const reasons: Readonly<Record<string, MessageKey>> = {
  tool_review_denied: "taskSession.failure.reason.toolReviewDenied",
  tool_review_disabled: "taskSession.failure.reason.toolReviewDisabled",
  tool_review_failed: "taskSession.failure.reason.toolReviewFailed",
  creation_model_authorization_denied: "taskSession.failure.reason.creationModelAuthorizationDenied",
  model_output_schema_mismatch: "taskSession.failure.reason.modelOutputInvalid",
  model_output_invalid_json: "taskSession.failure.reason.modelOutputInvalid",
  model_output_incomplete: "taskSession.failure.reason.modelOutputIncomplete",
  model_output_rejected: "taskSession.failure.reason.modelOutputRejected",
  provider_network_unavailable: "taskSession.failure.reason.networkUnavailable",
  provider_configuration_invalid: "taskSession.failure.reason.configurationInvalid",
  planning_model_unavailable: "agent.failure.reason.planningModelUnavailable",
  execution_model_unavailable: "taskSession.failure.reason.modelUnavailable",
  provider_authentication_failed: "taskSession.failure.reason.authenticationFailed",
  provider_permission_denied: "taskSession.failure.reason.permissionDenied",
  provider_rate_limited: "taskSession.failure.reason.rateLimited",
  provider_quota_exceeded: "taskSession.failure.reason.quotaExceeded",
  provider_request_rejected: "taskSession.failure.reason.requestRejected",
  provider_timeout: "taskSession.failure.reason.timeout",
};

export function formatTaskConversationFailure(
  failure: Pick<TaskConversationFailure, "code" | "stage" | "reason" | "retryable">,
  t: Translate,
): { readonly reason: string; readonly action: string } {
  return formatTaskFailure(failure.reason, failure.retryable, t);
}

function formatTaskFailure(
  reason: string | undefined,
  retryable: boolean,
  t: Translate,
): { readonly reason: string; readonly action: string } {
  const configuration = providerConfigurationMessages(reason);
  if (configuration) return { reason: t(configuration.reason), action: t(configuration.action) };
  let action: MessageKey = retryable ? "taskSession.failure.retryable" : "taskSession.failure.notRetryable";
  switch (reason) {
    case "tool_review_disabled": action = "taskSession.failure.action.enableReview"; break;
    case "tool_review_denied": action = "taskSession.failure.action.clarifyReview"; break;
    case "tool_review_failed": action = "taskSession.failure.action.checkReview"; break;
    case "creation_model_authorization_denied": action = "taskSession.failure.action.continueFromSavedVersion"; break;
    case "model_output_incomplete":
      action = "taskSession.failure.action.retryIncompleteOutput"; break;
    case "model_output_schema_mismatch": case "model_output_invalid_json":
    case "model_output_rejected": case "execution_model_unavailable": case "provider_request_rejected":
      action = "taskSession.failure.action.changeModel"; break;
    case "planning_model_unavailable": action = "agent.failure.action.changeModel"; break;
    case "provider_configuration_invalid": action = "taskSession.failure.action.checkModelSettings"; break;
    case "provider_network_unavailable":
      action = retryable ? "taskSession.failure.action.checkNetwork" : "taskSession.failure.action.checkNetworkAndProgress"; break;
    case "provider_authentication_failed": case "provider_permission_denied":
      action = "taskSession.failure.action.checkProvider"; break;
    case "provider_rate_limited": action = "taskSession.failure.action.waitRetry"; break;
    case "provider_quota_exceeded": action = "taskSession.failure.action.checkQuota"; break;
  }
  const reasonKey = reason !== undefined && Object.hasOwn(reasons, reason) ? reasons[reason]! : "taskSession.failure.reason.unknown";
  return { reason: t(reasonKey), action: t(action) };
}

export function formatHistoryDownloadFailure(detail: HistoryDetailV1, t: Translate) {
  const error = detail.terminal_diagnostic;
  if (error?.code !== "PROVIDER_TRANSIENT") return undefined;
  const provider = error.diagnostic?.provider;
  const generic = error.message === "Video result download or validation failed";
  if (provider ? provider.code !== "DOWNLOAD_FAILED" : !generic) return undefined;
  return {
    code: "DOWNLOAD_FAILED",
    reason: generic ? t("history.videoDownloadFailed") : error.message,
    action: detail.allow_cloud_task_lookup ? t("history.lookupCloudId") :
      !provider && !detail.cloud_tasks?.length ? t("history.missingCloudId") : undefined,
  };
}

export function formatTaskRunProviderFailure(error: Pick<OnePixErrorRecord, "diagnostic" | "retryable">, t: Translate) {
  const provider = error.diagnostic?.provider;
  if (provider?.code === "NETWORK_UNAVAILABLE" && provider.phase === "connect") {
    return { code: provider.code, ...formatTaskFailure("provider_network_unavailable", error.retryable, t) };
  }
  if (provider?.code !== "CONFIG_INVALID") return undefined;
  const reason = provider.configuration_issue ?? (provider.phase === "connect" ? "provider_connection_configuration_invalid" : undefined);
  if (reason === undefined) return undefined;
  return { code: provider.code, ...formatTaskFailure(reason, error.retryable, t) };
}

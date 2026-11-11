import type { AgentPublicErrorV1 } from "@onepix/agent-contracts";

import type { MessageKey } from "../../localization/catalogs.js";
import type { Translate } from "../../localization/core.js";

const SAFE_DIAGNOSTIC_CODE = /^[a-z][a-z0-9_]{0,63}$/u;

export function agentDiagnosticFailureLabel(
  error: AgentPublicErrorV1,
  t: Translate,
): string | undefined {
  if (error.diagnostic === undefined) return undefined;
  const diagnostic = error.diagnostic as {
    readonly reason: unknown;
    readonly stage: unknown;
  };
  const reason = agentFailureReasonKey(diagnostic.reason);
  const action = agentFailureActionKey(diagnostic.reason, error.retryable);
  return t("agent.failure.message", {
    action: t(action ?? "agent.failure.action.update"),
    code: safeDiagnosticCode(diagnostic.reason),
    reason: t(reason ?? "agent.failure.reason.unknown"),
    stage: agentFailureStageLabel(diagnostic.stage, t),
  });
}

export function agentFailureStageLabel(stage: unknown, t: Translate): string {
  const key = agentFailureStageKey(stage);
  return t(key ?? "agent.failure.stage.unknown");
}

function agentFailureStageKey(stage: unknown): MessageKey | undefined {
  switch (stage) {
    case "context_assembly": return "agent.failure.stage.contextAssembly";
    case "model_planning": return "agent.failure.stage.modelPlanning";
    case "plan_validation": return "agent.failure.stage.planValidation";
    case "task_start": return "agent.failure.stage.taskStart";
    case "session_recovery": return "agent.failure.stage.sessionRecovery";
    default: return undefined;
  }
}

function agentFailureReasonKey(reason: unknown): MessageKey | undefined {
  switch (reason) {
    case "agent_unavailable": return "agent.failure.reason.agentUnavailable";
    case "execution_model_unavailable": return "agent.failure.reason.executionModelUnavailable";
    case "invalid_planning_input": return "agent.failure.reason.invalidPlanningInput";
    case "model_output_invalid_json": return "agent.failure.reason.modelOutputInvalidJson";
    case "model_output_incomplete": return "agent.failure.reason.modelOutputIncomplete";
    case "model_output_rejected": return "agent.failure.reason.modelOutputRejected";
    case "model_output_empty": return "agent.failure.reason.modelOutputEmpty";
    case "model_output_invalid_response": return "agent.failure.reason.modelOutputInvalidResponse";
    case "model_output_schema_mismatch": return "agent.failure.reason.modelOutputSchemaMismatch";
    case "prompt_too_large": return "agent.failure.reason.promptTooLarge";
    case "provider_authentication_failed": return "agent.failure.reason.providerAuthenticationFailed";
    case "provider_configuration_invalid": return "agent.failure.reason.providerConfigurationInvalid";
    case "provider_network_unavailable": return "agent.failure.reason.providerNetworkUnavailable";
    case "provider_permission_denied": return "agent.failure.reason.providerPermissionDenied";
    case "provider_quota_exceeded": return "agent.failure.reason.providerQuotaExceeded";
    case "provider_rate_limited": return "agent.failure.reason.providerRateLimited";
    case "provider_request_rejected": return "agent.failure.reason.providerRequestRejected";
    case "provider_request_failed": return "agent.failure.reason.providerRequestFailed";
    case "provider_timeout": return "agent.failure.reason.providerTimeout";
    case "provider_unavailable": return "agent.failure.reason.providerUnavailable";
    case "stale_context": return "agent.failure.reason.staleContext";
    case "unexpected_internal_failure": return "agent.failure.reason.unexpectedInternalFailure";
    default: return undefined;
  }
}

function agentFailureActionKey(
  reason: unknown,
  retryable: boolean,
): MessageKey | undefined {
  switch (reason) {
    case "execution_model_unavailable": return "agent.failure.action.changeModel";
    case "invalid_planning_input": return "agent.failure.action.checkSettings";
    case "prompt_too_large": return "agent.failure.action.reduceContext";
    case "provider_configuration_invalid": return "agent.failure.action.reconfigureProvider";
    case "provider_authentication_failed":
    case "provider_permission_denied":
      return "agent.failure.action.checkSettings";
    case "provider_quota_exceeded": return "agent.failure.action.checkQuota";
    case "provider_rate_limited": return "agent.failure.action.retry";
    case "model_output_incomplete":
    case "model_output_rejected":
    case "model_output_empty":
    case "model_output_invalid_response":
    case "provider_request_rejected": return "agent.failure.action.changeModel";
    case "provider_network_unavailable":
    case "provider_request_failed":
    case "provider_timeout":
    case "provider_unavailable":
      return "agent.failure.action.checkProvider";
    case "agent_unavailable":
    case "model_output_invalid_json":
    case "model_output_schema_mismatch":
    case "stale_context":
    case "unexpected_internal_failure":
      return retryable ? "agent.failure.action.retry" : "agent.failure.action.checkSettings";
    default: return undefined;
  }
}

function safeDiagnosticCode(value: unknown): string {
  return typeof value === "string" && SAFE_DIAGNOSTIC_CODE.test(value)
    ? value
    : "unknown_diagnostic";
}

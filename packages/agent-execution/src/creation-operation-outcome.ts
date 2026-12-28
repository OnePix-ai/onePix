import type { CreationProcessSummary } from "@onepix/domain";

type Disposition = NonNullable<CreationProcessSummary["disposition"]>;
type Status = "running" | "unknown" | "succeeded" | "failed";
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** The host's observation decides whether an operation is settled. Error codes only refine that outcome. */
export function creationOperationOutcome(status: Status, output: unknown, tool: string) {
  const result = record(output);
  const error = record(result?.error);
  const reasons = [result, error, record(result?.failure), record(result?.rejection)];
  const receiptDeniesRetry = reasons.some(reason => reason?.retryable === false);
  const codes = reasons.flatMap(reason => [reason?.code, reason?.reason]);
  // Only these kernel error envelopes can carry a native, finite video rejection category.
  const category = result?.status === "failed" && typeof error?.code === "string" &&
    ["PROVIDER_REJECTED", "AUTH_FAILED", "PROVIDER_RATE_LIMITED", "PROVIDER_TRANSIENT"].includes(error.code)
    ? record(error?.provider_rejection)?.category : undefined;
  // A planner cannot repair an inconsistent grant or establish a missing receipt by retrying.
  // A missing file can be located again, and a timed-out read can use the normal bounded recovery.
  const workspaceBlocked = status === "failed" && tool.startsWith("workspace.") &&
    (result?.reason === "workspace_time_binding_mismatch" || result?.reason === "workspace_not_authorized" ||
      result?.reason === "workspace_operation_outcome_unknown");
  let disposition: Disposition | undefined;
  if (status === "unknown") disposition = "check_original";
  else if (status === "failed") {
    if (workspaceBlocked) disposition = "requires_attention";
    else if (tool === "web.search" && codes.includes("research_search_result_unavailable")) disposition = "search_result_unavailable";
    else if (tool.startsWith("browser.") && codes.includes("research_browser_session_unavailable")) disposition = "browser_unavailable";
    else if (codes.includes("QUOTA_EXCEEDED") || category === "quota") disposition = "provider_quota_exceeded";
    else if (codes.includes("AUTHENTICATION_FAILED") || codes.includes("AUTH_FAILED")) disposition = "provider_authentication_failed";
    else if (codes.includes("PERMISSION_DENIED") || category === "permission") disposition = "provider_permission_denied";
    else if (codes.includes("CONFIG_INVALID") || codes.includes("CONFIG_MISSING")) disposition = "provider_configuration_invalid";
    else if (codes.includes("PROVIDER_RATE_LIMITED") || codes.includes("RATE_LIMITED")) disposition = "provider_rate_limited";
    else if (codes.includes("PROVIDER_TRANSIENT")) {
      disposition = receiptDeniesRetry ? "provider_retry_disabled" : "provider_unavailable";
    } else if (codes.includes("PROVIDER_REJECTED")) disposition = "provider_rejected";
    else if (receiptDeniesRetry) disposition = "requires_attention";
  }
  const requiresUserAction = disposition === "provider_quota_exceeded" || disposition === "provider_authentication_failed" ||
    disposition === "provider_permission_denied" || disposition === "provider_configuration_invalid";
  return { disposition, deniesRetry: workspaceBlocked || receiptDeniesRetry || requiresUserAction };
}

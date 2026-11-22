import type { ModelCapabilityReason } from "@onepix/model-ports";
import type { PlanningVerificationState } from "../../hooks/usePlanningModelVerification.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/core.js";

const failureMessages: Partial<Record<ModelCapabilityReason, MessageKey>> = {
  authentication: "providers.planningVerifyAuthentication",
  timeout: "providers.planningVerifyTimeout",
  "rate-limited": "providers.planningVerifyRateLimit",
  "invalid-output": "providers.planningVerifyInvalidOutput",
  "protocol-unavailable": "providers.capabilityProtocolUnavailable",
  "parameter-rejected": "providers.planningVerifyParameterRejected",
  "model-unavailable": "providers.planningVerifyModelUnavailable",
  "network-unavailable": "providers.planningVerifyNetworkUnavailable",
};

export function PlanningVerificationStatus({ status, onRetry, disabled = false }: {
  readonly status: PlanningVerificationState | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly disabled?: boolean;
}): React.JSX.Element | null {
  const { t } = useI18n();
  if (!status || status.phase === "ready") return null;
  const checking = status.phase === "checking";
  const message = checking ? "providers.verifyingPlanning"
    : failureMessages[status.reason ?? "request-failed"] ?? (status.phase === "unsupported"
      ? "providers.planningJsonUnsupported" : "providers.capabilityInconclusive");
  return <span className={checking ? "quiet-text" : "error-text"} role={checking ? "status" : "alert"}>
    {t(message)}
    {!checking && onRetry ? <button className="planning-verification__retry" type="button" disabled={disabled} onClick={onRetry}>{t("providers.retryPlanningVerification")}</button> : null}
  </span>;
}

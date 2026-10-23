import type { PlanningVerificationState } from "../../hooks/usePlanningModelVerification.js";
import { useI18n } from "../../localization/LocaleProvider.js";

export function PlanningVerificationStatus({ status, onRetry, disabled = false }: {
  readonly status: PlanningVerificationState | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly disabled?: boolean;
}): React.JSX.Element | null {
  const { t } = useI18n();
  if (!status || status.phase === "ready") return null;
  const checking = status.phase === "checking";
  const message = checking ? "providers.verifyingPlanning"
    : status.phase === "unsupported" ? "providers.planningJsonUnsupported"
    : status.reason === "authentication" ? "providers.planningVerifyAuthentication"
    : status.reason === "timeout" ? "providers.planningVerifyTimeout"
    : status.reason === "rate-limited" ? "providers.planningVerifyRateLimit"
    : status.reason === "invalid-output" ? "providers.planningVerifyInvalidOutput"
    : status.reason === "protocol-unavailable" ? "providers.capabilityProtocolUnavailable"
    : "providers.capabilityInconclusive";
  return <span className={checking ? "quiet-text" : "error-text"} role={checking ? "status" : "alert"}>
    {t(message)}
    {!checking && onRetry ? <button className="planning-verification__retry" type="button" disabled={disabled} onClick={onRetry}>{t("providers.retryPlanningVerification")}</button> : null}
  </span>;
}

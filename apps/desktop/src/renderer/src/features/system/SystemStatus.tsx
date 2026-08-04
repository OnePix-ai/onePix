import { CircleAlert, CircleCheck, LoaderCircle, RotateCcw } from "lucide-react";

import { useI18n } from "../../localization/LocaleProvider.js";

export type HealthState = "failed" | "loading" | "ready";

interface SystemStatusProps {
  onRetry(): void;
  state: HealthState;
}

export function SystemStatus({ onRetry, state }: SystemStatusProps): React.JSX.Element {
  const { t } = useI18n();
  const content = {
    failed: {
      icon: CircleAlert,
      label: t("system.unavailable"),
      tone: "error",
    },
    loading: {
      icon: LoaderCircle,
      label: t("system.checking"),
      tone: "loading",
    },
    ready: {
      icon: CircleCheck,
      label: t("system.ready"),
      tone: "healthy",
    },
  }[state];
  const Icon = content.icon;

  return (
    <section className="workbench-band system-band" aria-labelledby="system-heading">
      <div className="band-content system-content">
        <div>
          <p className="section-kicker">{t("system.kicker")}</p>
          <h2 id="system-heading">{t("system.heading")}</h2>
        </div>
        <div className={`health-state health-state--${content.tone}`} role="status">
          <Icon aria-hidden="true" className={state === "loading" ? "spin" : undefined} size={18} />
          <span>{content.label}</span>
        </div>
        {state === "failed" ? (
          <button
            aria-label={t("system.retry")}
            className="icon-button"
            onClick={onRetry}
            title={t("system.retry")}
            type="button"
          >
            <RotateCcw aria-hidden="true" size={17} />
          </button>
        ) : null}
      </div>
    </section>
  );
}

import { CircleAlert, CircleCheck, LoaderCircle, RotateCcw } from "lucide-react";

export type HealthState = "failed" | "loading" | "ready";

interface SystemStatusProps {
  onRetry(): void;
  state: HealthState;
}

export function SystemStatus({ onRetry, state }: SystemStatusProps): React.JSX.Element {
  const content = {
    failed: {
      icon: CircleAlert,
      label: "Utility unavailable",
      tone: "error",
    },
    loading: {
      icon: LoaderCircle,
      label: "Checking Utility",
      tone: "loading",
    },
    ready: {
      icon: CircleCheck,
      label: "Utility ready",
      tone: "healthy",
    },
  }[state];
  const Icon = content.icon;

  return (
    <section className="workbench-band system-band" aria-labelledby="system-heading">
      <div className="band-content system-content">
        <div>
          <p className="section-kicker">System</p>
          <h2 id="system-heading">Utility</h2>
        </div>
        <div className={`health-state health-state--${content.tone}`} role="status">
          <Icon aria-hidden="true" className={state === "loading" ? "spin" : undefined} size={18} />
          <span>{content.label}</span>
        </div>
        {state === "failed" ? (
          <button
            aria-label="Retry Utility health"
            className="icon-button"
            onClick={onRetry}
            title="Retry Utility health"
            type="button"
          >
            <RotateCcw aria-hidden="true" size={17} />
          </button>
        ) : null}
      </div>
    </section>
  );
}

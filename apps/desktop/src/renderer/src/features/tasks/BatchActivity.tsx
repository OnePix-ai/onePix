import type { BatchActivity as BatchActivityEvent } from "../../../../preload/api.js";
import {
  Ban,
  Check,
  Circle,
  LoaderCircle,
  Minus,
  Square,
  TriangleAlert,
  X,
} from "lucide-react";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey, Translate } from "../../localization/core.js";

export interface BatchActivityState {
  readonly activity?: BatchActivityEvent;
  readonly error?: string;
  readonly phase: BatchActivityEvent["phase"] | "starting";
  readonly topics: readonly string[];
}

export interface BatchActivityProps {
  readonly activity?: BatchActivityState;
  readonly onCancel: () => void;
  readonly showCancelControl?: boolean;
}

export function BatchActivity({
  activity,
  onCancel,
  showCancelControl = true,
}: BatchActivityProps): React.JSX.Element {
  const { t } = useI18n();
  const canCancel = activity?.phase === "running" ||
    activity?.phase === "cancelling";
  const completed = activity?.activity?.completed ?? 0;
  const total = activity?.topics.length ?? 0;
  const items = activity?.activity?.items ?? activity?.topics.map((_, index) => ({
    index,
    status: "pending" as const,
  })) ?? [];

  return (
    <article
      aria-label={t("tasks.batch.activity")}
      className={`batch-activity batch-activity--${activity?.phase ?? "idle"}`}
    >
      {activity === undefined ? (
        <p className="quiet-text">{t("tasks.batch.empty")}</p>
      ) : (
        <>
          <div className="batch-activity-header">
            <div>
              <p className="task-status">{t(`tasks.batch.phase.${activity.phase}`)}</p>
              <h3>{t("tasks.batch.completeCount", { completed, total })}</h3>
            </div>
            {showCancelControl && canCancel ? (
              <button
                aria-label={t("tasks.batch.cancel")}
                className="icon-button icon-button--danger"
                disabled={activity.phase === "cancelling"}
                onClick={onCancel}
                title={t("tasks.batch.cancel")}
                type="button"
              >
                <Square aria-hidden="true" size={16} />
              </button>
            ) : null}
          </div>
          <progress
            aria-label={t("tasks.batch.progress")}
            className="task-progress"
            max={Math.max(total, 1)}
            value={completed}
          />
          {activity.error === undefined ? null : (
            <p className="error-text activity-diagnostic" role="alert">
              <TriangleAlert aria-hidden="true" size={15} />
              <span>{batchMessage(activity.error, t)}</span>
            </p>
          )}
          <ol aria-label={t("tasks.batch.items")} className="batch-progress-list">
            {items.map((item) => (
              <li className="batch-progress-row" key={item.index}>
                <span className="batch-progress-index">{item.index + 1}</span>
                <span className="batch-progress-topic">
                  {activity.topics[item.index]}
                </span>
                <span className={`batch-progress-status batch-progress-status--${item.status}`}>
                  <StatusIcon status={item.status} />
                  <span>{t(statusKey(item.status))}</span>
                </span>
              </li>
            ))}
          </ol>
        </>
      )}
    </article>
  );
}

function StatusIcon({
  status,
}: {
  readonly status: BatchActivityEvent["items"][number]["status"];
}): React.JSX.Element {
  switch (status) {
    case "cancelled":
      return <Ban aria-hidden="true" size={14} />;
    case "failed":
      return <X aria-hidden="true" size={14} />;
    case "not_started":
      return <Minus aria-hidden="true" size={14} />;
    case "pending":
      return <Circle aria-hidden="true" size={14} />;
    case "running":
      return <LoaderCircle aria-hidden="true" className="spin" size={14} />;
    case "succeeded":
      return <Check aria-hidden="true" size={14} />;
  }
}

function statusKey(
  status: BatchActivityEvent["items"][number]["status"],
): MessageKey {
  return status === "not_started"
    ? "tasks.batch.item.notStarted"
    : `tasks.batch.item.${status}`;
}

function batchMessage(value: string, t: Translate): string {
  if (value === "Batch could not be started") {
    return t("tasks.batch.error.start");
  }
  if (value === "Batch control failed") {
    return t("tasks.batch.error.control");
  }
  return value;
}

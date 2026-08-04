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

export interface BatchActivityState {
  readonly activity?: BatchActivityEvent;
  readonly error?: string;
  readonly phase: BatchActivityEvent["phase"] | "starting";
  readonly topics: readonly string[];
}

export interface BatchActivityProps {
  readonly activity?: BatchActivityState;
  readonly onCancel: () => void;
}

export function BatchActivity({
  activity,
  onCancel,
}: BatchActivityProps): React.JSX.Element {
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
      aria-label="Batch activity"
      className={`batch-activity batch-activity--${activity?.phase ?? "idle"}`}
    >
      {activity === undefined ? (
        <p className="quiet-text">No active batch</p>
      ) : (
        <>
          <div className="batch-activity-header">
            <div>
              <p className="task-status">{activity.phase}</p>
              <h3>{completed} of {total} complete</h3>
            </div>
            {canCancel ? (
              <button
                aria-label="Cancel batch"
                className="icon-button icon-button--danger"
                disabled={activity.phase === "cancelling"}
                onClick={onCancel}
                title="Cancel batch"
                type="button"
              >
                <Square aria-hidden="true" size={16} />
              </button>
            ) : null}
          </div>
          <progress
            aria-label="Batch progress"
            className="task-progress"
            max={Math.max(total, 1)}
            value={completed}
          />
          {activity.error === undefined ? null : (
            <p className="error-text activity-diagnostic" role="alert">
              <TriangleAlert aria-hidden="true" size={15} />
              <span>{activity.error}</span>
            </p>
          )}
          <ol aria-label="Batch items" className="batch-progress-list">
            {items.map((item) => (
              <li className="batch-progress-row" key={item.index}>
                <span className="batch-progress-index">{item.index + 1}</span>
                <span className="batch-progress-topic">
                  {activity.topics[item.index]}
                </span>
                <span className={`batch-progress-status batch-progress-status--${item.status}`}>
                  <StatusIcon status={item.status} />
                  <span>{statusLabel(item.status)}</span>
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

function statusLabel(
  status: BatchActivityEvent["items"][number]["status"],
): string {
  return status === "not_started" ? "Not started" :
    `${status.charAt(0).toUpperCase()}${status.slice(1)}`;
}

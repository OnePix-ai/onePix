import type { PlaybackRef } from "@onepix/domain";
import { RotateCcw, Square, TriangleAlert } from "lucide-react";

export type TaskPhase =
  | "cancelled"
  | "cancelling"
  | "completed"
  | "failed"
  | "interrupted"
  | "resuming"
  | "running"
  | "starting";

export interface ActivityWarning {
  readonly message: string;
}

export interface TaskActivityState {
  readonly action: string;
  readonly error?: { readonly message: string; readonly retryable: boolean };
  readonly phase: TaskPhase;
  readonly playback?: PlaybackRef;
  readonly progress: number;
  readonly warnings: readonly ActivityWarning[];
}

export interface TaskActivityProps {
  readonly activity?: TaskActivityState;
  readonly onCancel: () => void;
  readonly onResume: () => void;
}

export function TaskActivity({ activity, onCancel, onResume }: TaskActivityProps): React.JSX.Element {
  const canCancel = activity?.phase === "running" || activity?.phase === "cancelling";
  const canResume = activity?.phase === "interrupted" ||
    (activity?.phase === "failed" && activity.error?.retryable === true);
  return (
    <article aria-label="Task activity" className={`task-activity-card task-activity-card--${activity?.phase ?? "idle"}`}>
      {activity === undefined ? (
        <p className="quiet-text">No active task</p>
      ) : (
        <>
          <div className="task-card-header">
            <div>
              <p className="task-status">{activity.phase}</p>
              <h3>{activity.action}</h3>
            </div>
            {canCancel ? (
              <button aria-label="Cancel task" className="icon-button icon-button--danger" disabled={activity.phase === "cancelling"} onClick={onCancel} title="Cancel task" type="button">
                <Square aria-hidden="true" size={16} />
              </button>
            ) : null}
            {canResume ? (
              <button aria-label="Resume task" className="icon-button" onClick={onResume} title="Resume task" type="button">
                <RotateCcw aria-hidden="true" size={16} />
              </button>
            ) : null}
          </div>
          <progress aria-label="Task progress" className="task-progress" max={100} value={Math.round(activity.progress * 100)} />
          {activity.error === undefined ? null : (
            <p className="error-text activity-diagnostic" role="alert">
              <TriangleAlert aria-hidden="true" size={15} />
              <span>{activity.error.message}</span>
            </p>
          )}
          {activity.warnings.length === 0 ? null : (
            <ul aria-label="Task warnings" className="warning-list">
              {activity.warnings.map((warning, index) => (
                <li key={`${String(index)}:${warning.message}`}>{warning.message}</li>
              ))}
            </ul>
          )}
          {activity.playback === undefined ? null : (
            <video aria-label="Completed video" className="result-video" controls src={activity.playback.url} />
          )}
        </>
      )}
    </article>
  );
}

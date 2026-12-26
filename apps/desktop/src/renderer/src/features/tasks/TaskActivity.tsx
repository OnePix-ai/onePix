import { formatTaskErrorMessage, formatTaskRunProviderFailure } from "./task-failure-format.js";
import { VideoPlayer } from "../media/VideoPlayer.js";
import type { OnePixErrorRecord, PlaybackRef } from "@onepix/domain";
import { RotateCcw, Square, TriangleAlert } from "lucide-react";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey, Translate } from "../../localization/core.js";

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
  readonly error?: Pick<OnePixErrorRecord, "message" | "retryable" | "diagnostic">;
  readonly phase: TaskPhase;
  readonly playback?: PlaybackRef;
  readonly progress: number;
  readonly warnings: readonly ActivityWarning[];
}

export interface TaskActivityProps {
  readonly activity?: TaskActivityState;
  readonly onCancel: () => void;
  readonly onResume: () => void;
  readonly showCancelControl?: boolean;
}

export function TaskActivity({
  activity,
  onCancel,
  onResume,
  showCancelControl = true,
}: TaskActivityProps): React.JSX.Element {
  const { t } = useI18n();
  const canCancel = activity?.phase === "running" || activity?.phase === "cancelling";
  const canResume = activity?.phase === "interrupted" ||
    (activity?.phase === "failed" && activity.error?.retryable === true);
  const providerFailure = activity?.error && formatTaskRunProviderFailure(activity.error, t);
  return (
    <article aria-label={t("tasks.activity.label")} className={`task-activity-card task-activity-card--${activity?.phase ?? "idle"}`}>
      {activity === undefined ? (
        <p className="quiet-text">{t("tasks.activity.empty")}</p>
      ) : (
        <>
          <div className="task-card-header">
            <div>
              <p className="task-status">{t(`tasks.activity.phase.${activity.phase}`)}</p>
              <h3>{activityMessage(activity.action, t)}</h3>
            </div>
            {showCancelControl && canCancel ? (
              <button aria-label={t("tasks.activity.cancel")} className="icon-button icon-button--danger" disabled={activity.phase === "cancelling"} onClick={onCancel} title={t("tasks.activity.cancel")} type="button">
                <Square aria-hidden="true" size={16} />
              </button>
            ) : null}
            {canResume ? (
              <button aria-label={t("tasks.activity.resume")} className="icon-button" onClick={onResume} title={t("tasks.activity.resume")} type="button">
                <RotateCcw aria-hidden="true" size={16} />
              </button>
            ) : null}
          </div>
          <progress aria-label={t("tasks.activity.progress")} className="task-progress" max={100} value={Math.round(activity.progress * 100)} />
          {activity.error === undefined ? null : (
            <p className="error-text activity-diagnostic" role="alert">
              <TriangleAlert aria-hidden="true" size={15} />
              <span>
                {providerFailure?.reason ?? formatTaskErrorMessage(activityMessage(activity.error.message, t), t)}
                {providerFailure && <><br /><span>{providerFailure.action}</span></>}
              </span>
            </p>
          )}
          {activity.warnings.length === 0 ? null : (
            <ul aria-label={t("tasks.activity.warnings")} className="warning-list">
              {activity.warnings.map((warning, index) => (
                <li key={`${String(index)}:${warning.message}`}>{warning.message}</li>
              ))}
            </ul>
          )}
          {activity.playback === undefined ? null : (
            <VideoPlayer label={t("tasks.activity.video")} className="result-video"  src={activity.playback.url} />
          )}
        </>
      )}
    </article>
  );
}

const ACTIVITY_MESSAGES: Readonly<Record<string, MessageKey>> = Object.freeze({
  "Cancelling task": "tasks.activity.action.cancelling",
  "Resuming task": "tasks.activity.action.resuming",
  "Starting task": "tasks.activity.action.starting",
  "Task control failed": "tasks.activity.action.controlFailed",
  "Task could not be started": "tasks.activity.action.startFailed",
  "Task resumed": "tasks.activity.action.resumed",
  "Task started": "tasks.activity.action.started",
});

function activityMessage(value: string, t: Translate): string {
  const key = Object.hasOwn(ACTIVITY_MESSAGES, value) ? ACTIVITY_MESSAGES[value] : undefined;
  return key === undefined ? value : t(key);
}

import type { HistoryDetailV1, TaskSessionRunSummaryV1 } from "@onepix/contracts";
import type { TaskId } from "@onepix/domain";
import { Archive, Download, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { historyStatusLabel } from "../history/history-format.js";

const PENDING_LATEST_RETRY_LIMIT = 4;
const PENDING_LATEST_RETRY_MS = 150;

export function selectDefaultRun(
  runs: readonly TaskSessionRunSummaryV1[],
): TaskId | undefined {
  return [...runs].reverse().find((run) =>
    run.status === "completed" && run.artifact_available
  )?.task_id ?? runs.find((run) => run.selected)?.task_id ?? runs.at(-1)?.task_id;
}

export function TaskRunPanel({
  api,
  runs,
}: {
  readonly api: Pick<OnePixApi, "history" | "task">;
  readonly runs: readonly TaskSessionRunSummaryV1[];
}): React.JSX.Element | null {
  const { t } = useI18n();
  const [details, setDetails] = useState<ReadonlyMap<TaskId, HistoryDetailV1>>(new Map());
  const [selected, setSelected] = useState<TaskId>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<"export" | "load" | "resume" | "save">();
  const [reloadRevision, setReloadRevision] = useState(0);
  const [retryRevision, setRetryRevision] = useState(0);
  const generation = useRef(0);
  const observedRunIdentity = useRef<string | undefined>(undefined);
  const pendingLatestSelection = useRef<TaskId | undefined>(undefined);
  const pendingRetryAttempt = useRef(0);
  const pendingRetryTimer = useRef<number | undefined>(undefined);
  const runIdentity = runs.map((run) => run.task_id).join("|");
  const runKey = runs.map((run) => [
    run.task_id,
    run.status,
    run.artifact_available ? "artifact" : "pending",
    run.updated_at,
  ].join(":")).join("|");

  useEffect(() => {
    const request = ++generation.current;
    if (pendingRetryTimer.current !== undefined) {
      window.clearTimeout(pendingRetryTimer.current);
      pendingRetryTimer.current = undefined;
    }
    const firstRunObservation = observedRunIdentity.current === undefined;
    const linkedRunsChanged = !firstRunObservation &&
      observedRunIdentity.current !== runIdentity;
    observedRunIdentity.current = runIdentity;
    if (linkedRunsChanged) {
      pendingLatestSelection.current = runs.at(-1)?.task_id;
      pendingRetryAttempt.current = 0;
    }
    if (runs.length === 0) {
      setDetails(new Map());
      setSelected(undefined);
      pendingLatestSelection.current = undefined;
      pendingRetryAttempt.current = 0;
      return;
    }
    setBusy("load");
    setError(undefined);
    const schedulePendingRetry = (
      availableDetails: ReadonlyMap<TaskId, HistoryDetailV1>,
    ): void => {
      const pending = pendingLatestSelection.current;
      if (
        pending === undefined ||
        !runs.some(({ task_id: taskId }) => taskId === pending) ||
        availableDetails.has(pending) ||
        pendingRetryAttempt.current >= PENDING_LATEST_RETRY_LIMIT
      ) return;
      pendingRetryAttempt.current += 1;
      pendingRetryTimer.current = window.setTimeout(() => {
        pendingRetryTimer.current = undefined;
        setRetryRevision((revision) => revision + 1);
      }, PENDING_LATEST_RETRY_MS);
    };
    void Promise.all(runs.map(async (run) => {
      try {
        return [run.task_id, await api.history.get(run.task_id)] as const;
      } catch {
        return undefined;
      }
    }))
      .then((entries) => {
        if (generation.current !== request) return;
        const available = entries.filter((entry) => entry !== undefined);
        const next = new Map(available);
        if (available.length === 0) {
          if (firstRunObservation && pendingLatestSelection.current === undefined) {
            pendingLatestSelection.current = runs.at(-1)?.task_id;
            pendingRetryAttempt.current = 0;
          }
          setDetails(new Map());
          setError(t("taskSession.runs.loadFailed"));
          schedulePendingRetry(next);
          return;
        }
        setDetails(next);
        setSelected((current) => {
          const pending = pendingLatestSelection.current;
          if (pending !== undefined && next.has(pending)) {
            pendingLatestSelection.current = undefined;
            pendingRetryAttempt.current = 0;
            return pending;
          }
          if (current !== undefined && runs.some(run => run.task_id === current)) return current;
          // A missing history projection must not silently switch playback/save to
          // an older output. Keep the intended version and expose its unavailable state.
          return selectDefaultRun(runs);
        });
        schedulePendingRetry(next);
      }, () => {
        if (generation.current === request) setError(t("taskSession.runs.loadFailed"));
      }).finally(() => {
        if (generation.current === request) setBusy(undefined);
      });
    return () => {
      generation.current += 1;
      if (pendingRetryTimer.current !== undefined) {
        window.clearTimeout(pendingRetryTimer.current);
        pendingRetryTimer.current = undefined;
      }
    };
  }, [api.history, reloadRevision, retryRevision, runIdentity, runKey, t]);

  const detail = selected === undefined ? undefined : details.get(selected);
  const orderedRuns = useMemo(() => [...runs].reverse(), [runKey]);
  if (runs.length === 0) return null;

  const mutate = async (kind: "export" | "save"): Promise<void> => {
    if (selected === undefined || busy !== undefined) return;
    setBusy(kind);
    setError(undefined);
    try {
      if (kind === "save") await api.history.saveVideo(selected);
      else await api.history.exportTask(selected);
    } catch {
      setError(t(kind === "save" ? "history.operation.saveFailed" : "history.operation.exportFailed"));
    } finally {
      setBusy(undefined);
    }
  };

  const resume = async (): Promise<void> => {
    if (selected === undefined || busy !== undefined) return;
    setBusy("resume");
    setError(undefined);
    try {
      await api.task.resume(selected);
      setReloadRevision((revision) => revision + 1);
    } catch {
      setError(t("tasks.activity.action.controlFailed"));
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <section className="task-run-panel" aria-labelledby="task-run-heading">
      <div className="task-session-section-heading">
        <h3 id="task-run-heading">{t("taskSession.runs.heading")}</h3>
        <label>
          <span className="sr-only">{t("taskSession.runs.select")}</span>
          <select
            aria-label={t("taskSession.runs.select")}
            onChange={(event) => {
              pendingLatestSelection.current = undefined;
              pendingRetryAttempt.current = 0;
              if (pendingRetryTimer.current !== undefined) {
                window.clearTimeout(pendingRetryTimer.current);
                pendingRetryTimer.current = undefined;
              }
              setSelected(event.currentTarget.value as TaskId);
            }}
            value={selected ?? ""}
          >
            {orderedRuns.map((run) => (
              <option key={run.task_id} value={run.task_id}>
                {t("taskSession.runs.version", { ordinal: run.ordinal })}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error === undefined ? null : <p className="inline-error" role="alert">{error}</p>}
      {busy === "load" ? (
        <p role="status">{t("history.loadingDetail")}</p>
      ) : detail === undefined ? (
        <div>
          <p>{t("taskSession.runs.unavailable")}</p>
          <button aria-label={t("history.refreshMedia")} className="icon-button"
            onClick={() => setReloadRevision(revision => revision + 1)} type="button">
            <RefreshCw aria-hidden="true" size={16} />
          </button>
        </div>
      ) : (
        <>
          <div className={`history-status history-status--${detail.summary.status} task-status`}>
            {historyStatusLabel(detail.summary.status, t)}
          </div>
          {(detail.warnings ?? []).length === 0 ? null : (
            <ul aria-label={t("tasks.activity.warnings")} className="task-warnings">
              {(detail.warnings ?? []).map((warning) => <li key={warning}>{warning}</li>)}
            </ul>
          )}
          {detail.terminal_diagnostic == null ? null : (
            <div className="history-diagnostic" role="alert">
              <code>{detail.terminal_diagnostic.code}</code>
              <p>{detail.terminal_diagnostic.message}</p>
            </div>
          )}
          {detail.final_media === undefined ? (
            <div className="history-media-unavailable">{t("history.finalVideoUnavailable")}</div>
          ) : (
            <video
              aria-label={t("history.finalVideo")}
              className="task-run-video"
              controls
              preload="metadata"
              src={detail.final_media.url}
            />
          )}
          <div className="task-run-actions">
            {detail.summary.resumable || detail.terminal_diagnostic?.retryable === true ? (
              <button
                className="secondary-button"
                disabled={busy !== undefined}
                onClick={() => void resume()}
                type="button"
              >
                <RefreshCw aria-hidden="true" size={16} />
                {t("tasks.activity.resume")}
              </button>
            ) : null}
            <button
              className="secondary-button"
              disabled={busy !== undefined || detail.final_media === undefined}
              onClick={() => void mutate("save")}
              type="button"
            >
              <Download aria-hidden="true" size={16} />
              {t("history.saveFinalVideo")}
            </button>
            <button
              className="secondary-button"
              disabled={busy !== undefined || !detail.export_eligible}
              onClick={() => void mutate("export")}
              type="button"
            >
              <Archive aria-hidden="true" size={16} />
              {t("history.exportArchive")}
            </button>
            <button
              aria-label={t("history.refreshMedia")}
              className="icon-button"
              disabled={busy !== undefined}
              onClick={() => {
                setReloadRevision((revision) => revision + 1);
              }}
              type="button"
            >
              <RefreshCw aria-hidden="true" size={16} />
            </button>
          </div>
        </>
      )}
    </section>
  );
}

import { makeVideoFeedbackImage, type DraftMessageImage } from "./MessageImages.js";
import { CloudTaskList, useCloudDownload } from "./CloudTaskList.js";
import { TaskWorkStatus } from "./TaskWorkStatus.js";
import { VideoPlayer } from "../media/VideoPlayer.js";
import {StyleExecutionStatus} from "./StyleExecutionStatus.js";
import type { HistoryDetailV1, TaskSessionDetailViewV1, TaskSessionRunSummaryV1 } from "@onepix/contracts";
import { creationDeliveryOutput, type TaskId } from "@onepix/domain";
import { Archive, Download, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { historyStatusLabel } from "../history/history-format.js";
import { formatHistoryDownloadFailure, formatTaskErrorMessage, formatTaskRunProviderFailure } from "./task-failure-format.js";

const PENDING_LATEST_RETRY_LIMIT = 4;
const PENDING_LATEST_RETRY_MS = 150;

function projectWorkerInterruption(detail: HistoryDetailV1): HistoryDetailV1 {
  if (detail.summary.status !== "running" && detail.summary.status !== "pending") return detail;
  return {
    ...detail,
    summary: {
      ...detail.summary,
      status: "interrupted",
      resumable: true,
      diagnostic_code: "TASK_INTERRUPTED",
    },
    terminal_diagnostic: { code: "TASK_INTERRUPTED", message: "Task interrupted", retryable: true },
  };
}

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
  creation,onVideoFeedback,
}: {
  readonly api: Pick<OnePixApi, "history" | "task">;
  readonly runs: readonly TaskSessionRunSummaryV1[];
  readonly creation?: TaskSessionDetailViewV1;
  readonly onVideoFeedback?: ((image:DraftMessageImage)=>void) | undefined;
}): React.JSX.Element | null {
  const { t } = useI18n();
  const [details, setDetails] = useState<ReadonlyMap<TaskId, HistoryDetailV1>>(new Map());
  const [selected, setSelected] = useState<TaskId>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<"export" | "load" | "resume" | "save">();
  const [reloadRevision, setReloadRevision] = useState(0);
  const downloads = useCloudDownload(api.history.recoverDownload, () => {
    setReloadRevision(revision => revision + 1);
  });
  const [retryRevision, setRetryRevision] = useState(0);
  const generation = useRef(0);
  const observedRunIdentity = useRef<string | undefined>(undefined);
  const pendingLatestSelection = useRef<TaskId | undefined>(undefined);
  const pendingRetryAttempt = useRef(0);
  const pendingRetryTimer = useRef<number | undefined>(undefined);
  const workerInterruptions = useRef(new Map<TaskId, number>());
  const detailsRef = useRef(details);
  detailsRef.current = details;
  const runIdentity = runs.map((run) => run.task_id).join("|");
  const runKey = runs.map((run) => [
    run.task_id,
    run.status,
    run.artifact_available ? "artifact" : "pending",
    run.updated_at,
  ].join(":")).join("|");

  useEffect(() => {
    const linked = new Set(runs.map(run => run.task_id));
    for (const taskId of workerInterruptions.current.keys()) {
      if (!linked.has(taskId)) workerInterruptions.current.delete(taskId);
    }
    // The public preload API filters and validates events for each subscribed ID.
    if (typeof api.task?.subscribe !== "function") return;
    let active = true;
    const disposers = runs.map(run => api.task.subscribe(run.task_id, event => {
      if (!active) return;
      if (event.event_type === "interrupted") {
        workerInterruptions.current.set(run.task_id, generation.current);
        setDetails(previous => {
          const detail = previous.get(run.task_id);
          if (detail === undefined) return previous;
          const next = new Map(previous);
          next.set(run.task_id, projectWorkerInterruption(detail));
          return next;
        });
        setBusy(current => current === "load" ? undefined : current);
      } else if (event.event_type !== "progress") {
        // A queued resume request or its admission failure does not prove recovery.
        if (event.event_type === "running") workerInterruptions.current.delete(run.task_id);
        setReloadRevision(revision => revision + 1);
      }
    }));
    return () => {
      active = false;
      for (const dispose of disposers) dispose();
    };
  }, [api.task, runIdentity]);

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
        const snapshot = await api.history.get(run.task_id);
        if (snapshot.summary.task_id !== run.task_id) return;
        return [run.task_id, snapshot] as const;
      } catch {
        return undefined;
      }
    }))
      .then((entries) => {
        if (generation.current !== request) return;
        const available = entries.filter((entry) => entry !== undefined);
        const next = new Map(available.map(([taskId, detail]) => {
          const interruptedAfter = workerInterruptions.current.get(taskId);
          if (interruptedAfter === undefined) return [taskId, detail] as const;
          // Only a read started after interruption can observe Main's current
          // recovery proof. A pre-crash response may have a newer JSON timestamp
          // than our cache while still waiting for another run in this batch.
          if (detail.summary.status !== "running" && detail.summary.status !== "pending" ||
            request > interruptedAfter) {
            workerInterruptions.current.delete(taskId);
            return [taskId, detail] as const;
          }
          return [taskId, projectWorkerInterruption(detail)] as const;
        }));
        for (const run of runs) {
          const current = detailsRef.current.get(run.task_id);
          if (!next.has(run.task_id) && current?.summary.status === "interrupted") {
            next.set(run.task_id, current);
          }
        }
        if (next.size === 0) {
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
  // A single generation stage can poll the same provider for many minutes
  // without any task status change. Read just the visible run's local history.
  useEffect(() => {
    if (!selected || detail?.summary.status !== "running") return;
    let active = true;
    let timer: number;
    const refresh = async () => {
      const revision = generation.current;
      try {
        const latest = await api.history.get(selected);
        if (!active || revision !== generation.current || latest.summary.task_id !== selected) return;
        setDetails(previous => {
          const prior = previous.get(selected);
          if (prior?.summary.status !== "running") return previous;
          return new Map(previous).set(selected, latest);
        });
      } catch {
        // Keep the last verified detail if a simultaneous history write is busy.
      } finally {
        if (active) timer = window.setTimeout(refresh, 15_000);
      }
    };
    timer = window.setTimeout(refresh, 15_000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [api.history, selected, detail?.summary.status]);
  const terminal = detail?.terminal_diagnostic;
  const providerFailure = terminal == null || !detail ? undefined :
    formatHistoryDownloadFailure(detail, t) ?? formatTaskRunProviderFailure(terminal, t);
  const finalMedia=detail?.final_media;
  const match=(ref:{task_id:string;digest:string})=>!!finalMedia&&ref.task_id===finalMedia.task_id&&ref.digest===finalMedia.digest;
  const current=creation?.creation_document;
  const quality=creation?.creation?.quality_report?.report;
  const preview=creation?.creation?.phase_preview;
  const output=creation?.creation_production?.final_video;
  const assessed=quality?.artifacts.find(ref=>ref.kind==="video"&&match(ref));
  const currentFinal=current?.work_kind!=="video"||current.delivery_fps===undefined||creation?.creation?.phase==="completed";
  const source=assessed && quality ? {artifact:assessed,documentRevision:quality.work.revision} :
    preview&&match(preview.preview) ? {artifact:preview.preview,documentRevision:preview.document_revision} :
    output&&match(output)&&current&&currentFinal ? {artifact:output,documentRevision:current.revision} : undefined;
  const fps=source&&current?.work_kind==="video"&&source.documentRevision===current.revision?creationDeliveryOutput(current).fps:undefined;
  const orderedRuns = useMemo(() => [...runs].reverse(), [runKey]);
  if (runs.length === 0) return null;

  const selectRun = (id: TaskId) => {
    pendingLatestSelection.current = undefined;
    pendingRetryAttempt.current = 0;
    if (pendingRetryTimer.current !== undefined) {
      window.clearTimeout(pendingRetryTimer.current);
      pendingRetryTimer.current = undefined;
    }
    setSelected(id);
  };

  const mutate = async (kind: "export" | "save"): Promise<void> => {
    if (selected === undefined || busy !== undefined || downloads.busy) return;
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
    if (selected === undefined || busy !== undefined || downloads.busy) return;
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
            onChange={event => selectRun(event.currentTarget.value as TaskId)}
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
      {busy !== "load" && <TaskWorkStatus runs={runs} details={details} selected={selected}
        creation={creation} download={downloads.state} select={selectRun} />}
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
            {detail.summary.stage_preview ? t("history.stagePreview") : historyStatusLabel(detail.summary.status, t)}
          </div>
          {detail.style_execution?<StyleExecutionStatus summary={detail.style_execution}/>:null}
          {(detail.warnings ?? []).length === 0 ? null : (
            <ul aria-label={t("tasks.activity.warnings")} className="task-warnings">
              {(detail.warnings ?? []).map((warning) => <li key={warning}>{warning}</li>)}
            </ul>
          )}
          {terminal == null ? null : (
            <div className="history-diagnostic" role="alert">
              <code>{providerFailure?.code ?? terminal.code}</code>
              <p>{providerFailure?.reason ?? formatTaskErrorMessage(terminal.message, t)}</p>
              {providerFailure?.action && <p>{providerFailure.action}</p>}
            </div>
          )}
          <CloudTaskList detail={detail} downloads={downloads} disabled={busy !== undefined || downloads.busy} />
          {detail.final_media === undefined ? (
            <div className="history-media-unavailable">{t("history.finalVideoUnavailable")}</div>
          ) : (
            <VideoPlayer
              label={t(detail.summary.stage_preview ? "history.stagePreview" : "history.finalVideo")}
              className="task-run-video"

              preload="metadata"
              src={detail.final_media.url}
              fps={fps}
              onCapture={onVideoFeedback ? frame=>onVideoFeedback(makeVideoFeedbackImage(t("agent.images.captureName",{time:(frame.timestampMs/1000).toFixed(3)}),frame,source)) : undefined}
              onDownload={()=>mutate("save")}
            />
          )}
          {detail.last_frame && (
            <figure className="history-last-frame">
              <img alt={t("tasks.happywan.last_frame")} loading="lazy" src={detail.last_frame.url} />
              <figcaption>{t("tasks.happywan.last_frame")}</figcaption>
            </figure>
          )}
          {detail.summary.series_recovery_available ? <p className="history-media-unavailable">{t("taskSession.runs.seriesRecoveryScope")}</p> : null}
          {detail.summary.series_supplement_available ? <p className="history-media-unavailable">{t("taskSession.runs.seriesSupplementScope")}</p> : null}
          <div className="task-run-actions">
            {detail.summary.series_supplement_available || detail.summary.resumable || detail.terminal_diagnostic?.retryable === true || detail.summary.status === "running" || detail.summary.status === "pending" ? (
              <button
                className="secondary-button"
                disabled={busy !== undefined || downloads.busy}
                onClick={() => void resume()}
                type="button"
              >
                <RefreshCw aria-hidden="true" size={16} />
                {t(detail.summary.series_supplement_available ? "taskSession.runs.seriesSupplement" :
                  detail.summary.series_recovery_available ? "taskSession.runs.seriesRecovery" :
                  detail.summary.status === "running" || detail.summary.status === "pending" ? "tasks.activity.checkRecovery" : "tasks.activity.resume")}
              </button>
            ) : null}
            <button
              className="secondary-button"
              disabled={busy !== undefined || downloads.busy || detail.final_media === undefined}
              onClick={() => void mutate("save")}
              type="button"
            >
              <Download aria-hidden="true" size={16} />
              {t(detail.summary.stage_preview ? "history.saveStagePreview" : "history.saveFinalVideo")}
            </button>
            <button
              className="secondary-button"
              disabled={busy !== undefined || downloads.busy || !detail.export_eligible}
              onClick={() => void mutate("export")}
              type="button"
            >
              <Archive aria-hidden="true" size={16} />
              {t("history.exportArchive")}
            </button>
            <button
              aria-label={t("history.refreshMedia")}
              className="icon-button"
              disabled={busy !== undefined || downloads.busy}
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

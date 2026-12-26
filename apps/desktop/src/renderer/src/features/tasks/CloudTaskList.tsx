import type { HistoryDetailV1 } from "@onepix/contracts";
import { cloudDownloadRequestSchema, cloudDownloadResultSchema, type CloudDownloadRequestV1 } from "@onepix/contracts/cloud-tasks";
import { useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { VideoPlayer } from "../media/VideoPlayer.js";
import { CopyableTaskId } from "./CopyableTaskId.js";

type DownloadState = {
  task_id: string;
  cloud_task_key: string | undefined;
  phase: "pending" | "failed" | "saved";
};

export function useCloudDownload(
  recoverDownload: OnePixApi["history"]["recoverDownload"],
  refresh: (taskId: CloudDownloadRequestV1["task_id"]) => void,
) {
  const [state, setState] = useState<DownloadState>();
  const pending = useRef(false);
  async function start(input: CloudDownloadRequestV1) {
    if (pending.current) return;
    pending.current = true;
    const scope = { task_id: input.task_id, cloud_task_key: "cloud_task_key" in input ? input.cloud_task_key : undefined };
    setState({ ...scope, phase: "pending" });
    try {
      const result = cloudDownloadResultSchema.parse(await recoverDownload(input));
      if (result.task_id !== input.task_id ||
          ("cloud_task_key" in input && result.cloud_task_key !== input.cloud_task_key)) throw Error("cloud_download_mismatch");
      if (!result.artifact) {
        setState(undefined);
        refresh(input.task_id);
        return;
      }
    } catch {
      setState({ ...scope, phase: "failed" });
      return;
    } finally {
      pending.current = false;
    }
    setState({ ...scope, phase: "saved" });
    refresh(input.task_id);
  }
  return { state, start, busy: state?.phase === "pending" };
}

function CloudTaskLookup({ taskId, downloads, disabled }: {
  readonly taskId: CloudDownloadRequestV1["task_id"];
  readonly downloads: ReturnType<typeof useCloudDownload>;
  readonly disabled: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  const [value, setValue] = useState("");
  const phase = downloads.state?.task_id === taskId ? downloads.state.phase : undefined;
  const request = cloudDownloadRequestSchema.safeParse({ task_id: taskId, cloud_task_id: value.trim() });
  if (phase === "saved") return <span role="status">{t("history.downloadSaved")}</span>;
  return (
    <form className="cloud-task-lookup" onSubmit={event => {
      event.preventDefault();
      if (!disabled && request.success) void downloads.start(request.data);
    }}>
      <input
        aria-label={t("history.enterCloudId")}
        aria-invalid={!!value.trim() && !request.success}
        autoComplete="off"
        disabled={disabled}
        onChange={event => setValue(event.currentTarget.value)}
        placeholder={t("history.enterCloudId")}
        spellCheck={false}
        value={value}
      />
      <button className="secondary-button" disabled={disabled || !request.success} type="submit">
        {t(phase === "pending" ? "history.recoveringDownload" : "history.lookupDownload")}
      </button>
      {phase === "failed" && <span role="alert">{t("history.lookupFailed")}</span>}
    </form>
  );
}

export function CloudTaskList({ detail, downloads, disabled }: {
  readonly detail: HistoryDetailV1;
  readonly downloads?: ReturnType<typeof useCloudDownload> | undefined;
  readonly disabled: boolean;
}): React.JSX.Element | null {
  const { t } = useI18n();
  const { task_id } = detail.summary;
  if (!detail.cloud_tasks?.length) {
    return detail.allow_cloud_task_lookup && downloads
      ? <CloudTaskLookup key={task_id} taskId={task_id} downloads={downloads} disabled={disabled} />
      : null;
  }
  const operation = downloads?.state?.task_id === task_id ? downloads.state : undefined;
  return (
    <section className="history-detail-section">
      <h4>{t("history.cloudTasks")}</h4>
      <ul className="cloud-tasks">
        {detail.cloud_tasks.map(row => {
          const { cloud_task_key, cloud_task_id, media } = row;
          const phase = operation?.cloud_task_key === cloud_task_key ? operation.phase : undefined;
          const saved = !!row.artifact || phase === "saved";
          const check = row.next_action === "refresh_cloud_status" || row.next_action === "wait";
          const remote = row.remote_status;
          return (
            <li key={cloud_task_key}>
              <div className="cloud-task-heading">
                <span>{row.provider_id} · {row.model_id}</span>
                <strong>{saved ? t("history.cloudStatus.downloaded") : remote
                  ? t(`history.remoteStatus.${remote}`) : t(`history.cloudStatus.${row.status}`)}</strong>
              </div>
              <CopyableTaskId taskId={cloud_task_id} cloudTask />
              {row.checked_at && <small>{t("history.cloudChecked")} {new Date(row.checked_at).toLocaleString()}</small>}
              {row.issue && <small role="status">{t(`history.cloudIssue.${row.issue}`)}</small>}
              {downloads && (row.can_recover && !saved || row.next_action === "reconcile" || row.next_action === "refresh_cloud_status") ? (
                <button
                  className="secondary-button"
                  disabled={disabled || downloads.busy}
                  onClick={() => void downloads.start({ task_id, cloud_task_key, ...(check && {refresh_only:true as const}) })}
                  type="button"
                >
                  {t(phase === "pending" ? "history.cloudChecking" : check ? "history.cloudCheck" :
                    row.next_action === "reconcile" ? "history.reconcile" : "history.recoverDownload")}
                </button>
              ) : null}
              {downloads && check && !saved && !row.issue && (row.can_recover || row.next_action === "refresh_cloud_status") &&
                <button className="secondary-button" type="button" disabled={disabled || downloads.busy}
                  onClick={() => void downloads.start({task_id,cloud_task_key,follow_until_ready:true})}>
                  {t("history.followDownload")}
                </button>}
              {!saved && phase === "failed" ? <span role="alert">{t("history.downloadFailed")}</span> : null}
              {saved ? <span role="status">{t("history.downloadSaved")}</span> : null}
              {media && (row.capability === "video" ? (
                <VideoPlayer label={t("history.downloadPreview")} preload="none" src={media.url} />
              ) : (
                <img alt={t("history.downloadPreview")} loading="lazy" src={media.url} />
              ))}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

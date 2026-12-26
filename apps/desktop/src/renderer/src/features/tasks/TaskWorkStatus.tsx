import { projectTaskWorkStatus, type HistoryDetailV1, type TaskSessionDetailViewV1, type TaskSessionRunSummaryV1 } from "@onepix/contracts";
import type { TaskId } from "@onepix/domain";
import { useI18n } from "../../localization/LocaleProvider.js";
import type { useCloudDownload } from "./CloudTaskList.js";

/** Keep playback on the user's chosen output, including after reopening an
 * earlier success while the active run is waiting for a cloud result. */
export function TaskWorkStatus({ runs, details, selected, creation, download, select }: {
  runs: readonly TaskSessionRunSummaryV1[];
  details: ReadonlyMap<TaskId, HistoryDetailV1>;
  selected: TaskId | undefined;
  creation: TaskSessionDetailViewV1 | undefined;
  download: ReturnType<typeof useCloudDownload>["state"];
  select: (id: TaskId) => void;
}) {
  const { t } = useI18n();
  return <>{runs.map(run => {
    const current = run.task_id === selected;
    if (!current && !run.selected) return null;
    const history = details.get(run.task_id);
    if (!history) return null;
    const status = projectTaskWorkStatus(run, creation, history.cloud_tasks);
    if (!status) return null;
    const states = new Set<string>();
    if (status.state && !(status.state === "delivered" && history.summary.stage_preview))
      states.add(t(`workStatus.${status.state}`));
    for (const receipt of status.receipts) {
      const active = download?.task_id === run.task_id && download.cloud_task_key === receipt.cloud_task_key;
      const state = active && download.phase === "pending" && receipt.state === "retrievable" ? "downloading" : receipt.state;
      states.add(t(`workStatus.${state}`));
    }
    if (!states.size) return null;
    const text = [...states].join(" · ");
    if (current) return <div key={run.task_id} role="status" aria-label={t("workStatus.label")}>{text}</div>;
    if (status.state === "delivered" || !status.state && status.receipts.every(row => row.state === "failed" || row.state === "retrieved")) return null;
    return <button type="button" className="secondary-button" key={run.task_id} onClick={() => select(run.task_id)}>
      {t("taskSession.runs.version", { ordinal: run.ordinal })} · {text}
    </button>;
  })}</>;
}

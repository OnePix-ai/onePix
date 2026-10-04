import type { TaskSessionRunSummaryV1 } from "@onepix/contracts";
import { useEffect, useMemo, useState } from "react";

import type { BatchEvent, OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { historyStatusLabel } from "../history/history-format.js";
import { BatchActivity, type BatchActivityState } from "./BatchActivity.js";

export function BatchSessionRunPanel({
  api,
  runs,
  topics: rawTopics,
}: {
  readonly api: Pick<OnePixApi, "batch">;
  readonly runs: readonly TaskSessionRunSummaryV1[];
  readonly topics: string;
}): React.JSX.Element | null {
  const { t } = useI18n();
  const latest = runs.at(-1);
  const topics = useMemo(
    () => rawTopics.split(/\r?\n/u).map((topic) => topic.trim()).filter(Boolean),
    [rawTopics],
  );
  const [activity, setActivity] = useState<BatchActivityState>();

  useEffect(() => {
    if (latest === undefined) return;
    setActivity(undefined);
    try {
      return api.batch.subscribe(latest.task_id, (event: BatchEvent) => {
        setActivity({
          activity: event,
          ...(event.error === undefined ? {} : { error: event.error.message }),
          phase: event.phase,
          topics,
        });
      });
    } catch {
      return;
    }
  }, [api.batch, latest?.task_id, topics]);

  if (latest === undefined) return null;
  if (activity !== undefined) {
    return <BatchActivity activity={activity} onCancel={() => undefined} showCancelControl={false} />;
  }
  const complete = latest.status === "completed";
  return (
    <article aria-label={t("tasks.batch.activity")} className="batch-activity">
      <div className="batch-activity-header">
        <div>
          <p className="task-status">
            {historyStatusLabel(latest.status === "queued" ? "pending" : latest.status, t)}
          </p>
          <h3>{complete
            ? t("tasks.batch.completeCount", { completed: topics.length, total: topics.length })
            : t("taskSession.runs.unavailable")}</h3>
        </div>
      </div>
    </article>
  );
}

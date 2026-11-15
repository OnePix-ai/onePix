import type { TaskSessionSummaryViewV1 } from "@onepix/contracts";
import type { TaskSessionId } from "@onepix/domain";

export interface SidebarTaskRow {
  readonly key: string;
  readonly task: TaskSessionSummaryViewV1;
  readonly selected: boolean;
}

export function sidebarTaskRows(
  tasks: readonly TaskSessionSummaryViewV1[],
  selectedId: TaskSessionId | undefined,
  selectedEpisodeVersionIds: readonly TaskSessionId[] = [],
): SidebarTaskRow[] {
  const rows = new Map<string, SidebarTaskRow>();
  const selectedVersions = new Set(selectedId === undefined ? [] : selectedEpisodeVersionIds);
  for (const task of tasks) {
    const relation = task.series_child;
    if (relation?.kind === "shared-assets") continue;
    const episode = relation?.kind === "episode" && task.parent_task_session_id ? relation : undefined;
    const key = episode
      ? JSON.stringify([task.project_id, task.parent_task_session_id, episode.series_id, episode.node_id])
      : task.task_session_id;
    const previous = rows.get(key);
    const older = previous?.task.series_child;
    const current = task.latest_episode ?? task;
    const currentEpisode = current.series_child;
    const representative = previous && currentEpisode?.kind === "episode" && older?.kind === "episode" &&
      older.parent_run_ordinal > currentEpisode.parent_run_ordinal ? previous.task : current;
    rows.set(key, {
      key,
      task: representative,
      selected: task.task_session_id === selectedId || current.task_session_id === selectedId ||
        selectedVersions.has(task.task_session_id) || selectedVersions.has(current.task_session_id) || previous?.selected === true,
    });
  }
  return [...rows.values()];
}

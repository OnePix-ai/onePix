import { ipcChannels, projectTaskSessionActivity, type TaskSessionActivityEventV1, type UtilityEvent } from "@onepix/contracts";

import { isTrustedAppDocumentUrl } from "./security-policy.js";

interface ActivityWindow {
  readonly webContents: {
    getURL(): string;
    send(channel: typeof ipcChannels.taskSessionActivity, event: TaskSessionActivityEventV1): void;
  };
}

export function createTaskSessionActivityProjection() {
  const active = new Map<string, TaskSessionActivityEventV1>();
  return (event: UtilityEvent): TaskSessionActivityEventV1 | undefined => {
    if (event.type === "task-session.changed" && "detail" in event.event) {
      const next = projectTaskSessionActivity(event.event.detail, event.event.timestamp);
      const status = next.latest_run?.status;
      if (!next.abnormal && next.phase === "running" && (status === "running" || status === "queued")) {
        active.set(next.task_session_id, next);
      } else active.delete(next.task_session_id);
      return next;
    }
    if (event.type !== "task.interrupted") return undefined;
    const prior = [...active.values()].find(activity => activity.latest_run?.task_id === event.task_id);
    if (!prior) return undefined;
    active.delete(prior.task_session_id);
    return { ...prior, phase: "idle", last_outcome: "failed", abnormal: true, timestamp: event.timestamp,
      latest_run: { task_id: event.task_id, status: "failed" } };
  };
}

export function broadcastTaskSessionActivity(windows: Iterable<ActivityWindow>, activity: TaskSessionActivityEventV1): void {
  for (const window of windows) {
    try {
      const contents = window.webContents;
      if (isTrustedAppDocumentUrl(contents.getURL())) {
        contents.send(ipcChannels.taskSessionActivity, activity);
      }
    } catch {
      // A closing renderer cannot prevent delivery to other windows.
    }
  }
}

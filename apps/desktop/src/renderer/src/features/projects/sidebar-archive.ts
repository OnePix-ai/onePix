import type { TaskSessionSummaryViewV1 } from "@onepix/contracts";
import type { TaskSessionId } from "@onepix/domain";
import { createContext, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { newTaskSessionOperationId } from "../tasks/task-session-identities.js";
import type { WorkspaceDestination } from "../workspace/workspace-state.js";

export function canArchiveTask(task: TaskSessionSummaryViewV1, running: boolean): boolean {
  return task.can_archive === true && !task.parent_task_session_id && !task.archived_at &&
    !running && task.phase !== "planning" && task.phase !== "running";
}

interface ArchiveChange {
  readonly task: TaskSessionSummaryViewV1;
  readonly succeeded: boolean;
}

// The project tree and search results share the same mutation and refresh.
export const SidebarArchiveContext = createContext<ReturnType<typeof useSidebarArchive> | undefined>(undefined);

export function useSidebarArchive(
  api: OnePixApi["taskSession"],
  destination: WorkspaceDestination,
  selectedParentSessionId: TaskSessionId | undefined,
  onNavigate: (next: WorkspaceDestination) => void,
) {
  const [change, setChange] = useState<ArchiveChange>();
  const [notice, setNotice] = useState<"success" | "failure">();
  const [pendingId, setPendingId] = useState<TaskSessionId>();
  const pending = useRef<symbol | undefined>(undefined);
  const current = useRef({ destination, selectedParentSessionId, onNavigate });
  useLayoutEffect(() => {
    current.current = { destination, selectedParentSessionId, onNavigate };
  });
  useLayoutEffect(() => {
    setPendingId(undefined);
    setNotice(undefined);
    return () => { pending.current = undefined; };
  }, [api]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  async function archive(task: TaskSessionSummaryViewV1, children: readonly TaskSessionId[]) {
    if (pending.current) return;
    const id = task.task_session_id;
    const request = Symbol(id);
    pending.current = request;
    setPendingId(id);
    setNotice(undefined);
    let succeeded = false;
    try {
      const result = await api.update({
        archived: true,
        expected_revision: task.revision,
        idempotency_key: newTaskSessionOperationId(),
        schema_version: 1,
        task_session_id: id,
      });
      succeeded = result.task_session_id === id && !!result.archived_at;
    } catch { /* Re-read eligibility and revision on conflicts as well. */ }
    if (pending.current !== request) return;
    pending.current = undefined;
    setPendingId(undefined);
    setChange({ task, succeeded });
    setNotice(succeeded ? "success" : "failure");
    // The user may have switched conversations while the mutation was in flight.
    const latest = current.current;
    const selected = latest.destination;
    if (succeeded && selected.kind === "task-session" && (
      selected.task_session_id === id || latest.selectedParentSessionId === id ||
      children.includes(selected.task_session_id)
    )) latest.onNavigate({ kind: "new-task" });
  }

  return { archive, change, notice, pendingId };
}

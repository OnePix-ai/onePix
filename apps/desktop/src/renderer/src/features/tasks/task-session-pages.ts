import type {
  TaskSessionListRequestV1,
  TaskSessionSummaryViewV1,
} from "@onepix/contracts";

import type { TaskSessionApi } from "../../../../preload/task-session-api.js";

export async function listAllTaskSessions(
  api: Pick<TaskSessionApi, "list">,
  request: Omit<TaskSessionListRequestV1, "cursor">,
): Promise<readonly TaskSessionSummaryViewV1[]> {
  const items: TaskSessionSummaryViewV1[] = [];
  const cursors = new Set<string>();
  let cursor: TaskSessionListRequestV1["cursor"];
  do {
    const page = await api.list({
      ...request,
      ...(cursor === undefined ? {} : { cursor }),
    });
    items.push(...page.items);
    const next = page.next_cursor;
    if (next !== undefined && cursors.has(next)) {
      throw new Error("task_session_cursor_cycle");
    }
    if (next !== undefined) cursors.add(next);
    cursor = next;
  } while (cursor !== undefined);
  return items;
}

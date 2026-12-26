import type { TaskSessionStore } from "@onepix/application";
import type { TaskSessionSummaryViewV1, TaskSessionUpdateRequestV1 } from "@onepix/contracts";
import { taskSessionSchema, type TaskSessionV1 } from "@onepix/domain";

/** Manual runs can finish in draft, and a chat can finish without producing media. */
export function settledForArchive(summary: TaskSessionSummaryViewV1): boolean {
  if (summary.persistence_warning || summary.activity_turn?.status === "active" ||
      ["planning", "awaiting_approval", "running"].includes(summary.phase)) return false;
  if (summary.latest_run) return ["completed", "failed", "cancelled"].includes(summary.latest_run.status);
  return summary.phase === "idle" || summary.activity_turn !== undefined;
}

/** Change visibility under the existing session CAS. Keep the content timestamp,
 * journal, execution identities and file ownership untouched, even on retries. */
export async function setTaskArchive(
  store: TaskSessionStore,
  current: TaskSessionV1,
  request: Pick<TaskSessionUpdateRequestV1, "expected_revision"> & {archived: boolean},
  clock: {now(): Date},
  canArchive: () => Promise<boolean>,
  conflict: () => Error,
): Promise<TaskSessionV1> {
  const {archived_at, ...content} = current;
  const unchanged = (archived_at !== undefined) === request.archived;
  if (unchanged && current.revision === request.expected_revision + 1) return current;
  if (current.revision !== request.expected_revision) throw conflict();
  if (unchanged) return current;
  if (request.archived && !await canArchive()) {
    throw Object.assign(Error("task_session_not_finished"), {code: "EXECUTION_BUSY"});
  }
  const next = taskSessionSchema.parse({
    ...content,
    ...(request.archived ? {archived_at: clock.now().toISOString()} : {}),
    revision: current.revision + 1,
  });
  if (!await store.save(next, current.revision)) throw conflict();
  return next;
}

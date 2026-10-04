import { createHash } from "node:crypto";

import type { TaskSessionStore } from "@onepix/application";
import { taskSessionSchema, type TaskId } from "@onepix/domain";

export interface LegacyTaskSessionHistorySummary {
  readonly created_at: string;
  readonly display_title?: string;
  readonly output_policy?: "global" | "project";
  readonly project_id?: string;
  readonly status: "queued" | "running" | "completed" | "failed" | "cancelled";
  readonly task_id: TaskId;
  readonly title?: string;
  readonly updated_at: string;
}

export interface LegacyTaskSessionHistoryReader {
  list(): Promise<readonly LegacyTaskSessionHistorySummary[]>;
}

export interface LegacyTaskSessionReconcileDependencies {
  readonly histories: LegacyTaskSessionHistoryReader;
  readonly sessions: TaskSessionStore;
}

/**
 * Gives pre-task-session pipeline runs a stable owner without rewriting their
 * immutable task ids or history bundles. The deterministic id and create-only
 * CAS make startup reconciliation safe to repeat after interruption.
 */
export async function reconcileLegacyTaskSessions(
  dependencies: LegacyTaskSessionReconcileDependencies,
): Promise<{ readonly created: number }> {
  const histories = await dependencies.histories.list();
  const linkedRuns = await collectLinkedRunIds(dependencies.sessions);
  let created = 0;

  for (const history of histories) {
    if (linkedRuns.has(history.task_id)) continue;
    const taskSessionId = legacySessionId(history.task_id);
    const existing = await dependencies.sessions.get(taskSessionId);
    if (existing !== undefined) {
      linkedRuns.add(history.task_id);
      continue;
    }
    const outputPolicy = history.output_policy ??
      (history.project_id === undefined ? "global" : "project");
    const session = taskSessionSchema.parse({
      agent_session_ids: [],
      created_at: history.created_at,
      display_title: history.display_title ?? history.title ?? history.task_id,
      kind: "manual",
      ...(terminalOutcome(history.status) === undefined
        ? {}
        : { last_outcome: terminalOutcome(history.status) }),
      output_policy: outputPolicy,
      phase: history.status === "running" ? "running" : "idle",
      ...(history.project_id === undefined ? {} : { project_id: history.project_id }),
      revision: 0,
      run_task_ids: [history.task_id],
      schema_version: 1,
      task_session_id: taskSessionId,
      updated_at: history.updated_at,
    });
    if (await dependencies.sessions.save(session, null)) {
      linkedRuns.add(history.task_id);
      created += 1;
    }
  }
  return { created };
}

async function collectLinkedRunIds(sessions: TaskSessionStore): Promise<Set<TaskId>> {
  const result = new Set<TaskId>();
  let cursor: string | undefined;
  do {
    const page = await sessions.list({
      ...(cursor === undefined ? {} : { cursor }),
      limit: 100,
    });
    for (const session of page.items) {
      for (const taskId of session.run_task_ids) result.add(taskId);
    }
    cursor = page.next_cursor;
  } while (cursor !== undefined);
  return result;
}

function legacySessionId(taskId: TaskId): `task_session_${string}` {
  return `task_session_${createHash("sha256")
    .update(`legacy:${taskId}`, "utf8")
    .digest("hex")
    .slice(0, 26)}`;
}

function terminalOutcome(
  status: LegacyTaskSessionHistorySummary["status"],
): "completed" | "failed" | "cancelled" | undefined {
  return status === "completed" || status === "failed" || status === "cancelled"
    ? status
    : undefined;
}

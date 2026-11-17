import {
  projectTaskSessionActivity,
  type HistoryTaskSummaryV1,
  type TaskSessionActivityEventV1,
  type TaskSessionDetailViewV1,
  type TaskSessionSummaryViewV1,
} from "@onepix/contracts";
import { taskSessionIdSchema } from "@onepix/domain";
import { useCallback, useEffect, useState } from "react";
import { z } from "zod";

import type { TaskSessionApi } from "../../../../preload/task-session-api.js";
import type { SidebarTaskActivity } from "./ProjectTree.js";

const storageKey = "onepix.sidebar-task-activity.v1";
const entryLimit = 1024;
const entrySchema = z.object({
  kind: z.enum(["idle", "running", "completed", "failed"]),
  taskKind: z.enum(["manual", "agent"]).optional(),
  result: z.string().max(320).optional(),
  runId: z.string().max(128).optional(),
  unread: z.boolean(),
  abnormal: z.boolean(),
  revision: z.number().int().nonnegative(),
  observedAt: z.number().finite(),
}).strict();
const storageSchema = z.array(z.tuple([taskSessionIdSchema, entrySchema]));
type Entry = z.infer<typeof entrySchema>;
type Entries = ReadonlyMap<string, Entry>;
type Observation = Omit<TaskSessionActivityEventV1, "timestamp">;

function statusOf(task: Observation) {
  const run = task.latest_run;
  const active = task.phase === "planning" || task.phase === "running" || run?.status === "running";
  const runOutcome = run?.status === "completed" || run?.status === "failed" || run?.status === "cancelled" ? run.status : undefined;
  const terminal = task.abnormal ? "failed" : runOutcome ?? (active ? undefined : task.last_outcome);
  const outcome = terminal === "cancelled" ? undefined : terminal;
  const result = outcome && (run?.status === outcome ? `${run.task_id}:${outcome}` :
    run ? `${run.task_id}:session:${outcome}` : `session:${outcome}`);
  const kind = active && !task.abnormal ? "running" : outcome ?? "idle";
  return { kind, result, runId: run?.task_id, abnormal: task.abnormal === true } as const;
}

function initialEntries(): Entries {
  try {
    const saved = storageSchema.safeParse(JSON.parse(window.localStorage.getItem(storageKey) ?? "[]"));
    if (saved.success) return new Map(saved.data);
  } catch { /* The sidebar still works when storage is unavailable. */ }
  return new Map();
}

function observe(entries: Entries, tasks: readonly Observation[], observedAt: number, live: boolean): Entries {
  let next: Map<string, Entry> | undefined;
  for (const task of tasks) {
    const id = task.task_session_id;
    const previous = (next ?? entries).get(id);
    if (previous && (previous.revision > task.revision ||
        previous.revision === task.revision && previous.observedAt > observedAt)) continue;
    const status = statusOf(task);
    // List summaries omit certain recovery faults carried by the live task detail.
    if (!live && previous?.abnormal && previous.revision === task.revision && previous.runId === status.runId &&
        (status.kind === "running" || (status.kind === "completed" && previous.result !== `${status.runId}:failed`))) continue;
    const unread = status.result === previous?.result ? previous?.unread === true :
      Boolean(status.result && status.kind !== "running" && (previous || live));
    if (previous && previous.taskKind === task.kind && previous.kind === status.kind && previous.result === status.result && previous.runId === status.runId &&
        previous.abnormal === status.abnormal && previous.revision === task.revision && previous.unread === unread) continue;
    next ??= new Map(entries);
    next.set(id, { ...status, taskKind: task.kind, unread, revision: task.revision, observedAt });
  }
  return next ?? entries;
}

function acknowledge(entries: Entries, detail: TaskSessionDetailViewV1 | undefined, output: HistoryTaskSummaryV1 | undefined): Entries {
  let next: Map<string, Entry> | undefined;
  if (detail) {
    const task = projectTaskSessionActivity(detail, detail.updated_at);
    const previous = entries.get(task.task_session_id);
    const status = statusOf(task);
    if (status.result && status.kind !== "running" && (!previous ||
        previous.unread && previous.result === status.result && previous.kind === status.kind)) {
      next = new Map(entries);
      next.set(task.task_session_id, previous ? { ...previous, unread: false } : {
        ...status, taskKind: task.kind, unread: false, revision: task.revision, observedAt: Date.parse(task.updated_at),
      });
    }
  }
  if (output && ["completed", "failed", "interrupted"].includes(output.status)) {
    const result = `${output.task_id}:${output.status === "completed" ? "completed" : "failed"}`;
    for (const [id, entry] of entries) {
      if (entry.unread && entry.result === result && entry.kind !== "running") {
        next ??= new Map(entries);
        next.set(id, { ...entry, unread: false });
      }
    }
  }
  return next ?? entries;
}

export function useSidebarTaskActivity(
  api: TaskSessionApi,
  viewedTask: TaskSessionDetailViewV1 | undefined,
  viewedOutput: HistoryTaskSummaryV1 | undefined,
) {
  const [state, setState] = useState(() => ({ entries: initialEntries(), refreshRevision: 0 }));
  useEffect(() => api.onActivity?.(event => {
    setState(previous => {
      const entries = observe(previous.entries, [event], Date.parse(event.timestamp), true);
      return entries === previous.entries ? previous : { entries, refreshRevision: previous.refreshRevision + 1 };
    });
  }), [api]);
  useEffect(() => {
    const acknowledgeVisible = () => {
      if (document.visibilityState === "hidden") return;
      setState(previous => {
        const entries = acknowledge(previous.entries, viewedTask, viewedOutput);
        return entries === previous.entries ? previous : { ...previous, entries };
      });
    };
    acknowledgeVisible();
    document.addEventListener("visibilitychange", acknowledgeVisible);
    return () => document.removeEventListener("visibilitychange", acknowledgeVisible);
  }, [state.entries, viewedTask, viewedOutput]);
  useEffect(() => {
    try {
      const pending: [string, Entry][] = [];
      const seen: [string, Entry][] = [];
      for (const record of state.entries) {
        const [, entry] = record;
        if (entry.unread || entry.kind === "running") pending.push(record);
        else if (entry.result) seen.push(record);
      }
      seen.sort(([, left], [, right]) => right.observedAt - left.observedAt);
      window.localStorage.setItem(storageKey, JSON.stringify([...pending, ...seen.slice(0, entryLimit)]));
    } catch { /* An unavailable store cannot block task navigation. */ }
  }, [state.entries]);
  const observeSummaries = useCallback((tasks: readonly TaskSessionSummaryViewV1[], startedAt: number) => {
    const summaries = tasks.flatMap(task => task.latest_episode ? [task, task.latest_episode] : [task]);
    setState(previous => {
      const entries = observe(previous.entries, summaries, startedAt, false);
      return entries === previous.entries ? previous : { ...previous, entries };
    });
  }, []);
  const activityForTask = (task: TaskSessionSummaryViewV1): SidebarTaskActivity | undefined => {
    const saved = state.entries.get(task.task_session_id);
    if (!saved || saved.revision < task.revision) return statusOf(task).kind === "running" ? "running" : undefined;
    if (saved.kind === "running") return "running";
    if (saved.unread) return saved.kind === "failed" ? "unread-error" : "unread";
    return undefined;
  };
  const kindForTask = (task: TaskSessionSummaryViewV1): TaskSessionSummaryViewV1["kind"] => {
    const saved = state.entries.get(task.task_session_id);
    return saved?.taskKind && saved.revision >= task.revision ? saved.taskKind : task.kind;
  };
  return { activityForTask, kindForTask, observeSummaries, refreshRevision: state.refreshRevision };
}

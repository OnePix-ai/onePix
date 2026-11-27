import type {
  HistoryTaskSummaryV1,
  TaskSessionActivityEventV1,
  TaskSessionDetailViewV1,
  TaskSessionSummaryViewV1,
} from "@onepix/contracts";
import { projectTaskSessionActivity } from "@onepix/contracts/task-session-activity";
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
  turnRevision: z.number().int().safe().nonnegative().optional(),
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
  const turn = task.activity_turn?.superseded_by_run ? undefined : task.activity_turn;
  const identity = { runId: run?.task_id, turnRevision: task.activity_turn?.revision, abnormal: task.abnormal === true };
  const active = task.phase === "planning" || task.phase === "running" || run?.status === "running";
  if (active && !task.abnormal) return { ...identity, kind: "running", result: undefined } as const;
  const runOutcome = run?.status === "completed" || run?.status === "failed" || run?.status === "cancelled" ? run.status : undefined;
  if (!task.abnormal && turn?.status === "cancelled") return { ...identity, kind: "idle", result: undefined } as const;
  // A yielded reply belongs to this turn even when a previous media run is still in the session.
  if (turn && (turn.status === "yielded" || turn.status === "failed" || (turn.status === "finished" && !runOutcome))) {
    const kind = turn.status === "failed" || task.abnormal ? "failed" : "completed";
    return { ...identity, kind, result: `turn:${turn.revision}:${turn.id}:${kind}` } as const;
  }
  const terminal = task.abnormal ? "failed" : runOutcome ?? task.last_outcome;
  const outcome = terminal === "cancelled" ? undefined : terminal;
  const result = outcome && (run?.status === outcome ? `${run.task_id}:${outcome}` :
    turn ? `turn:${turn.revision}:${turn.id}:${outcome}` :
    run ? `${run.task_id}:session:${outcome}` : `session:${outcome}`);
  return { ...identity, kind: outcome ?? "idle", result } as const;
}

function initialEntries(): Entries {
  try {
    const saved = storageSchema.safeParse(JSON.parse(window.localStorage.getItem(storageKey) ?? "[]"));
    if (saved.success) return new Map(saved.data);
  } catch { /* The sidebar still works when storage is unavailable. */ }
  return new Map();
}

function compareActivityRevision(task: Observation, previous: Entry): number {
  return task.revision - previous.revision || (task.activity_turn?.revision ?? 0) - (previous.turnRevision ?? 0);
}

function observe(entries: Entries, tasks: readonly Observation[], observedAt: number, live: boolean): Entries {
  let next: Map<string, Entry> | undefined;
  for (const task of tasks) {
    const id = task.task_session_id;
    const previous = (next ?? entries).get(id);
    const status = statusOf(task);
    if (previous) {
      const order = compareActivityRevision(task, previous);
      if (order < 0 || (order === 0 && previous.observedAt > observedAt)) continue;
    }
    // List summaries omit certain recovery faults carried by the live task detail.
    if (!live && previous?.abnormal && previous.revision === task.revision && previous.runId === status.runId &&
        previous.turnRevision === status.turnRevision &&
        (status.kind === "running" || status.kind === "idle" || (status.kind === "completed" && previous.result !== `${status.runId}:failed`))) continue;
    const result = status.kind === "running" ? previous?.result : status.result;
    const unread = result === previous?.result ? previous?.unread === true : Boolean(result && (previous || live));
    if (previous && previous.taskKind === task.kind && previous.kind === status.kind && previous.result === result && previous.runId === status.runId && previous.turnRevision === status.turnRevision &&
        previous.abnormal === status.abnormal && previous.revision === task.revision && previous.unread === unread) continue;
    next ??= new Map(entries);
    next.set(id, { ...status, result, taskKind: task.kind, unread, revision: task.revision, observedAt });
  }
  return next ?? entries;
}

function acknowledge(entries: Entries, detail: TaskSessionDetailViewV1 | undefined, output: HistoryTaskSummaryV1 | undefined): Entries {
  let next: Map<string, Entry> | undefined;
  if (detail) {
    const task = projectTaskSessionActivity(detail, detail.updated_at);
    const previous = entries.get(task.task_session_id);
    const status = statusOf(task);
    const order = previous ? compareActivityRevision(task, previous) : 1;
    const viewedPending = previous?.unread && previous.result === status.result && previous.kind === status.kind;
    const viewedRunning = previous?.kind === "running" && previous.runId === status.runId &&
      status.runId !== undefined && status.result !== previous.result && status.result === `${status.runId}:${status.kind}`;
    // The selected detail may display a reply before its background notification arrives.
    if (status.result && (order > 0 || (order === 0 && (viewedPending || viewedRunning)))) {
      next = new Map(entries);
      next.set(task.task_session_id, {
        ...status, taskKind: task.kind, unread: false, revision: task.revision,
        observedAt: Math.max(previous?.observedAt ?? 0, Date.parse(task.updated_at)),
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

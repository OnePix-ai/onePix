import { createHash } from "node:crypto";
import type { CreationJournalStore } from "@onepix/agent-contracts";
import type { TaskSessionStore } from "@onepix/application";
import {
  taskSessionDetailViewSchema, type TaskSessionDetailViewV1, type TaskSessionHistoryItemV1,
  type TaskSessionHistoryQueryV1, type TaskSessionHistoryReferenceV1,
} from "@onepix/contracts";
import { sameResourceScope, taskOwnershipScope, type TaskSessionV1 } from "@onepix/domain";
import type { FileWorkspaceOwnerStore } from "@onepix/persistence";
import { sessionTextLocator } from "@onepix/dsh-integration";
import { isPublicHistoryText } from "./creation-session-search.js";

interface HistorySource {
  sessions: Pick<TaskSessionStore, "get" | "list">;
  workspaceOwners: Pick<FileWorkspaceOwnerStore, "get">;
  journal: Required<Pick<CreationJournalStore, "visit">>;
  projectExists?(id: string): Promise<boolean>;
  inheritedArchive?(task: TaskSessionV1): Promise<string | undefined>;
}
type HistoryPage = NonNullable<TaskSessionDetailViewV1["history"]>;
type Candidate = { task: TaskSessionV1; archived: boolean };
type Message = { sequence: number; turn: number; role: "user" | "assistant"; text: string };
const unavailable = () => Object.assign(Error("task_history_unavailable"), { code: "NOT_FOUND" });
const conflict = () => Object.assign(Error("task_history_changed"), { code: "REVISION_CONFLICT" });

/** Bind to the persisted caller. A cursor, source id or previous search result confers no access. */
type HistoryCaller = string | { project_id: string | null };
async function openScope(source: HistorySource, caller: HistoryCaller, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const accessible = async (id: string) => {
    signal?.throwIfAborted();
    const task = await source.sessions.get(id);
    if (!task || task.task_session_id !== id || task.kind !== "agent") return;
    const grant = await source.workspaceOwners.get(id);
    if (grant && (grant.revoked || grant.source_read_revoked || !sameResourceScope(grant.scope,taskOwnershipScope(task)))) return;
    return task;
  };
  const owner = typeof caller === "string" ? await accessible(caller) : undefined;
  if (typeof caller === "string" && !owner) throw unavailable();
  const project = typeof caller === "string" ? owner?.project_id : caller.project_id ?? undefined;
  const checkProject = async () => {
    if (project && !await source.projectExists?.(project)) throw unavailable();
    signal?.throwIfAborted();
  };
  await checkProject();
  const selected = new Map<string, boolean>();
  const read = async (id: string, includeArchived?: boolean): Promise<Candidate | undefined> => {
    const task = await accessible(id);
    if (!task || task.project_id !== project) return;
    const archived = Boolean(task.archived_at ?? await source.inheritedArchive?.(task));
    if (archived && !includeArchived) return;
    return { task, archived };
  };
  return {
    owner, project, read, selected,
    async revalidate() {
      for (const [id, archived] of selected) {
        const latest = await read(id, archived);
        if (!latest || latest.archived !== archived) throw unavailable();
      }
      if (typeof caller === "string") {
        const current = await accessible(caller);
        if (!current || current.project_id !== project) throw unavailable();
      }
      await checkProject();
    },
  };
}

/** Visit yields validated events in committed order. Nothing leaves this request until
 * the store has verified the complete journal head and the caller is checked again. */
async function visitMessages(
  source: HistorySource, id: string, accept: (message: Message) => void, signal?: AbortSignal,
) {
  let previous = -1, turn = 0;
  const recovery = new Map<string, number>();
  await source.journal.visit(id, event => {
    signal?.throwIfAborted();
    if (event.task_session_id !== id || event.sequence <= previous) throw unavailable();
    const { sequence, payload } = event;
    previous = sequence;
    const user = payload.type === "user.message" || payload.type === "recovery.chat.message";
    if (!user && payload.type !== "assistant.response" && payload.type !== "phase.feedback.response" &&
        payload.type !== "recovery.chat.reply") return;
    if (user) turn++;
    if (payload.type === "recovery.chat.message") recovery.set(event.event_id, turn);
    const original = payload.type === "recovery.chat.reply" ? recovery.get(payload.message_event_id) : undefined;
    if (payload.type === "recovery.chat.reply") recovery.delete(payload.message_event_id);
    if (!payload.text.trim() || !isPublicHistoryText(payload.text)) return;
    accept({ sequence, role: user ? "user" : "assistant", text: payload.text, turn: original ?? turn });
  });
}

function projectMessage(
  source: Candidate, { sequence, turn, role, text }: Message, offset = 0, size = 480,
): TaskSessionHistoryItemV1 {
  const { task, archived } = source;
  if (offset < 0 || offset >= text.length || !Number.isSafeInteger(offset)) throw conflict();
  if (offset && /[\uDC00-\uDFFF]/u.test(text[offset]!)) offset--;
  const excerpt = text.slice(offset, offset + size).replace(/[\uD800-\uDBFF]$/u, "");
  return {
    task_session_id: task.task_session_id, archived, sequence, turn, role, excerpt,
    ...(offset ? { offset } : {}),
    display_title: isPublicHistoryText(task.display_title) ? task.display_title : task.task_session_id,
    sha256: createHash("sha256").update(text).digest("hex"),
  };
}

async function search(
  source: HistorySource, scope: Awaited<ReturnType<typeof openScope>>, query: TaskSessionHistoryQueryV1,
  signal?: AbortSignal,
): Promise<HistoryPage> {
  const owner = scope.owner?.task_session_id;
  const { cursor, include_archived: include } = query;
  const items: TaskSessionHistoryItemV1[] = [];
  if (query.mode === "context") {
    const target = query.target!;
    if (query.scope === "current" && target.task_session_id !== owner) throw unavailable();
    const candidate = await scope.read(target.task_session_id, include);
    if (!candidate) throw unavailable();
    let found = false, remaining = 2;
    const context: Message[] = [];
    await visitMessages(source, target.task_session_id, message => {
      if (message.sequence < target.sequence) {
        if (context.length >= 2) context.shift();
      } else if (message.sequence === target.sequence) found = true;
      else if (!found || remaining-- <= 0) return;
      context.push(message);
    }, signal);
    if (!found) throw unavailable();
    return { items: context.map(message => projectMessage(
      candidate, message, message.sequence === target.sequence ? target.offset : 0, 2000,
    )) };
  }

  const cross = query.scope === "project";
  const limit = query.page_size ?? 20;
  const locate = query.query ? sessionTextLocator(query.query) : undefined;
  const scan = async (id: string, required: boolean) => {
    const candidate = await scope.read(id, include);
    if (!candidate) {
      if (required) throw unavailable();
      return;
    }
    const window: Message[] = [];
    const before = cursor?.task_session_id === id ? cursor.sequence : undefined;
    let anchor = before === undefined;
    const room = limit + 1 - items.length;
    await visitMessages(source, id, message => {
      if (query.mode === "outline" && message.role !== "user") return;
      if (before !== undefined && message.sequence > before) return;
      if (locate && locate(message.text) < 0) return;
      if (message.sequence === before) { anchor = true; return; }
      window.push(message);
      if (window.length > room) window.shift();
    }, signal);
    if (!anchor) throw conflict();
    for (const message of window.reverse()) {
      const offset = locate ? Math.max(0, locate(message.text) - 100) : 0;
      items.push(projectMessage(candidate, message, offset));
    }
  };
  if (!cross) {
    if (!owner || cursor && cursor.task_session_id !== owner) throw unavailable();
    await scan(owner, true);
  } else {
    if (cursor && cursor.task_session_id === owner) throw unavailable();
    if (cursor) await scan(cursor.task_session_id, true);
    let after = cursor?.task_session_id;
    while (items.length <= limit) {
      signal?.throwIfAborted();
      const page = await source.sessions.list({
        project_id: scope.project ?? null, kind: "agent", limit: 100,
        ...(include ? {} : { archived: false }), ...(after ? { cursor: after } : {}),
      });
      for (const task of page.items) {
        const id = task.task_session_id;
        if (id === owner || task.project_id !== scope.project || task.kind !== "agent") continue;
        await scan(id, false);
        if (items.length > limit) break;
      }
      if (!page.next_cursor) break;
      if (after === page.next_cursor) throw conflict();
      after = page.next_cursor;
    }
  }
  if (items.length <= limit) return { items };
  items.pop();
  const { task_session_id, sequence } = items.at(-1)!;
  return { items, next_cursor: { task_session_id, sequence } };
}

export async function readDraftHistory(
  source: HistorySource, project_id: string | null, query: TaskSessionHistoryQueryV1, signal?: AbortSignal,
): Promise<HistoryPage> {
  const scope = await openScope(source, { project_id }, signal);
  const history = await search(source, scope, query, signal);
  for (const item of history.items) scope.selected.set(item.task_session_id, item.archived);
  await scope.revalidate();
  return history;
}

/** A history lookup must not reconcile production or expose the full task and its private messages. */
export async function readTaskHistory(
  source: HistorySource, ownerId: string, query: TaskSessionHistoryQueryV1, signal?: AbortSignal,
): Promise<TaskSessionDetailViewV1> {
  const scope = await openScope(source, ownerId, signal);
  const history = await search(source, scope, query, signal);
  for (const item of history.items) scope.selected.set(item.task_session_id, item.archived);
  await scope.revalidate();
  const task = scope.owner;
  if (!task) throw unavailable();
  return taskSessionDetailViewSchema.parse({
    schema_version: 1, task_session_id: ownerId, kind: task.kind, revision: task.revision,
    display_title: isPublicHistoryText(task.display_title) ? task.display_title : ownerId,
    created_at: task.created_at, updated_at: task.updated_at, output_policy: task.output_policy,
    ...(task.project_id ? { project_id: task.project_id } : {}),
    ...(task.archived_at ? { archived_at: task.archived_at } : {}),
    phase: task.phase, conversation: [], runs: [], agent_attempt_ids: [], history,
  });
}

export async function resolveTaskHistoryReferences(
  source: HistorySource, ownerId: HistoryCaller, references: readonly TaskSessionHistoryReferenceV1[], signal?: AbortSignal,
): Promise<TaskSessionHistoryItemV1[]> {
  const scope = await openScope(source, ownerId, signal);
  const results = new Map<TaskSessionHistoryReferenceV1, TaskSessionHistoryItemV1>();
  for (const id of new Set(references.map(ref => ref.task_session_id))) {
    const selected = references.filter(ref => ref.task_session_id === id);
    const candidate = await scope.read(id, selected.every(ref => ref.include_archived));
    if (!candidate) throw unavailable();
    scope.selected.set(id, candidate.archived);
    await visitMessages(source, id, message => {
      for (const ref of selected) {
        if (message.sequence !== ref.sequence) continue;
        const item = projectMessage(candidate, message, ref.offset, 2000);
        if (item.sha256 !== ref.sha256) throw conflict();
        results.set(ref, item);
      }
    }, signal);
  }
  await scope.revalidate();
  return references.map(ref => {
    const result = results.get(ref);
    if (!result) throw unavailable();
    return result;
  });
}

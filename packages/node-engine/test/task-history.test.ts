import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { creationJournalEventSchema, type CreationJournalEventV2 } from "@onepix/agent-contracts";
import type { TaskSessionListQuery } from "@onepix/application";
import { taskSessionSchema } from "@onepix/domain";
import { FileWorkspaceOwnerStore } from "@onepix/persistence";
import { CreationTaskSessionService } from "../src/internal/utility/task-session/creation-service.js";
import { CreationConversationReader } from "../src/internal/utility/task-session/creation-conversation.js";

const owner = "task_session_" + "a".repeat(26);
const other = "task_session_" + "b".repeat(26);
const archived = "task_session_" + "c".repeat(26);
const foreign = "task_session_" + "d".repeat(26);
const project = "project_" + "e".repeat(26);
const now = "2026-11-12T00:00:00Z";
const target = { task_session_id: other, sequence: 1 };
const inspect = { schema_version: 1 as const, task_session_id: owner };
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const line = "动作".repeat(1200) + "窗台 [a+b] 转身";
const user = (text: string) => ({ type: "user.message", text });

function fixture(global = false) {
  const tasks = [owner, other, archived, foreign].map(task_session_id => taskSessionSchema.parse({
    schema_version: 1, task_session_id, kind: "agent", phase: "idle", revision: 4, created_at: now, updated_at: now,
    display_title: task_session_id === other ? "第一集" : "剧集", agent_session_ids: [], run_task_ids: [],
    ...(task_session_id === archived ? { archived_at: now } : {}),
    ...(task_session_id === foreign ? { project_id: "project_" + "f".repeat(26), output_policy: "project" } :
      global ? { output_policy: "global" } : { project_id: project, output_policy: "project" }),
  }));
  const rows = new Map<string, unknown[]>([
    [owner, [user("第一轮"), { type: "control.notice", text: "内部指令" }, user("第二轮"), user("第三轮")]],
    [other, [
      user("开场"), user(line), { type: "control.notice", text: "窗台 [a+b] 内部指令" },
      { type: "assistant.response", continuation_id: "run", decision_event_id: "decision", text: "窗台 [A+B] 定格", verified_previews: [] },
      user("窗台 [a+b] password=private"), user("窗台 [a+b] https://invalid.test"), user("结束"),
    ]],
    [archived, [user("窗台 [a+b] 已归档")]],
    [foreign, [user("窗台 [a+b] 其他项目")]],
  ]);
  const get = vi.fn(async (id: string) => tasks.find(task => task.task_session_id === id));
  const list = vi.fn(async (query?: TaskSessionListQuery) => ({
    items: tasks.slice(query?.cursor ? tasks.findIndex(t => t.task_session_id === query.cursor) + 1 : 0),
  }));
  const visit = vi.fn(async (id: string, accept: (row: CreationJournalEventV2) => void) => {
    rows.get(id)?.forEach((payload, sequence) => accept(creationJournalEventSchema.parse({
      schema_version: 2, task_session_id: id, sequence, document_revision: 1, stage: "brief", payload,
      timestamp: now, event_id: "event:" + sequence,
    })));
  });
  const sessions = { get, list };
  const journal = { visit };
  const projectExists = vi.fn(async () => true);
  const root = import.meta.dirname;
  const source = { sessions, journal, projectExists, workspaceOwners: new FileWorkspaceOwnerStore(root) };
  const service = new CreationTaskSessionService({ entry: { journal, dependencies: { root } }, metadata: sessions, projectExists } as never);
  return { service, source, tasks, rows, visit, get, list, projectExists };
}

it("opens a bounded read-only turn outline with original event cursors and no execution dependencies", async () => {
  const { service } = fixture();
  const first = await service.get({ ...inspect, history: { mode: "outline", page_size: 2 } });
  expect(first.conversation).toEqual([]);
  expect(first.history).toMatchObject({
    items: [{ turn: 3, sequence: 3, excerpt: "第三轮" }, { turn: 2, sequence: 2, excerpt: "第二轮" }],
    next_cursor: { task_session_id: owner, sequence: 2 },
  });
  const last = await service.get({ ...inspect, history: { mode: "outline", cursor: first.history!.next_cursor! } });
  expect(last.history!.items.map(item => item.sequence)).toEqual([0]);
  expect(last.history!.next_cursor).toBeUndefined();
});

it("allows a new draft to search only its explicit workspace before creating anything", async () => {
  const { service, visit, projectExists } = fixture();
  const history = { mode: "search" as const, scope: "project" as const, query: "窗台" };
  const query = { schema_version: 1 as const, history, project_id: project };
  const page = await service.list(query);
  expect(page.items).toEqual([]);
  expect(page.history!.items.map(item => item.task_session_id)).toEqual([other, other]);
  expect(visit.mock.calls.map(([id]) => id)).toEqual([owner, other]);
  await expect(service.list({ ...query, project_id: null })).resolves.toMatchObject({ history: { items: [] } });
  await expect(service.list({ schema_version: 1, history })).rejects.toThrow();
  projectExists.mockResolvedValue(false);
  await expect(service.list(query)).rejects.toThrow();
  const initial = { ...inspect, output_policy: "project" as const, project_id: project, display_title: "新集",
    initial_message: "沿用第一集", idempotency_key: "task_session_operation_" + "q".repeat(26),
    history_references: [{ ...target, sha256: hash(line) }] };
  await expect(service.createAgent(initial)).rejects.toThrow("task_history_unavailable");
});

it("reads the latest visible events, then earlier ones across hidden gaps without duplicating the anchor", async () => {
  const { source, rows } = fixture();
  const reader = new CreationConversationReader(source.journal);
  const latest = await reader.page(owner, { latest: true, limit: 2 });
  expect(latest.items.map(item => item.sequence)).toEqual([2, 3]);
  expect(latest.previous_cursor).toBe(2);
  expect(latest.next_cursor).toBeUndefined();
  const first = await reader.page(owner, { before_sequence: latest.previous_cursor!, limit: 2 });
  expect(first.items.map(item => item.sequence)).toEqual([0]);
  expect(first.previous_cursor).toBeUndefined();
  // An old message too large for the UI must not prevent opening the latest page.
  rows.get(owner)![0] = user("a".repeat(65537));
  await expect(reader.page(owner, { latest: true, limit: 2 })).resolves.toEqual(latest);
});

it.each([true, false])("searches literal public text in the caller scope, including archive only when selected (global=%s)", async global => {
  const { service, visit, list } = fixture(global);
  const history = { mode: "search" as const, scope: "project" as const, query: "窗台 [a+b]", page_size: 1 };
  const first = (await service.get({ ...inspect, history })).history!;
  expect(list).toHaveBeenCalledWith(expect.objectContaining({ project_id: global ? null : project, kind: "agent" }));
  expect(first.items).toMatchObject([{ role: "assistant", turn: 2, sequence: 3, display_title: "第一集" }]);
  const next = (await service.get({ ...inspect, history: { ...history, cursor: first.next_cursor! } })).history!;
  expect(next.items).toMatchObject([{ ...target, excerpt: expect.stringContaining("窗台 [a+b]"), sha256: hash(line), archived: false }]);
  expect(next.next_cursor).toBeUndefined();
  expect(visit.mock.calls.every(([id]) => id === other)).toBe(true);
  const all = (await service.get({ ...inspect, history: { ...history, include_archived: true, page_size: 10 } })).history!;
  expect(all.items.map(item => item.task_session_id)).toEqual([other, other, archived]);
  expect(all.items.at(-1)?.archived).toBe(true);
  const around = (await service.get({ ...inspect, history: { mode: "context",
    target: { ...target, offset: next.items[0]!.offset } } })).history!;
  expect(around.items.map(item => item.sequence)).toEqual([0, 1, 3, 6]);
  expect(around.items[1]?.excerpt).toContain("窗台");
  expect(JSON.stringify(around)).not.toMatch(/private|invalid\.test|内部指令/u);
});

it("refuses inaccessible anchors and discards results on project revocation or a move during replay", async () => {
  const { service, projectExists, tasks, visit } = fixture();
  const context = (task_session_id: string, sequence = 0) => service.get({ ...inspect, history: { mode: "context", target: { task_session_id, sequence } } });
  await expect(context(foreign)).rejects.toThrow();
  await expect(context(archived)).rejects.toThrow();
  expect(visit).not.toHaveBeenCalled();
  await expect(context(other, 4)).rejects.toThrow();
  projectExists.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(context(other)).rejects.toThrow();
  const read = visit.getMockImplementation()!;
  visit.mockImplementationOnce(async (...args) => { await read(...args); tasks[1]!.project_id = tasks[3]!.project_id!; });
  await expect(context(other)).rejects.toThrow();
});

it.each([owner, other])("denies a revoked caller or source before and after journal replay (%s)", async id => {
  const { service, visit, source } = fixture();
  const { resolveTaskHistoryReferences } = await import("../src/internal/utility/task-session/task-history.js");
  const request = { ...inspect, history: { mode: "context" as const, target } };
  const record = { session_id:id, scope:{kind:"project" as const,project_id:project}, revoked:false };
  let permission: unknown = { ...record, revoked:true };
  const read = vi.spyOn(FileWorkspaceOwnerStore.prototype,"get")
    .mockImplementation(async key => key === id ? permission as never : undefined);
  try {
    await expect(service.get(request)).rejects.toThrow("task_history_unavailable");
    permission = { ...record, scope:{kind:"global"} };
    await expect(service.get(request)).rejects.toThrow("task_history_unavailable");
    expect(visit).not.toHaveBeenCalled();
    permission = record;
    const replay = visit.getMockImplementation()!;
    visit.mockImplementationOnce(async (...args) => {
      await replay(...args);
      permission = { ...record, source_read_revoked:true };
    });
    await expect(service.get(request)).rejects.toThrow("task_history_unavailable");
    await expect(resolveTaskHistoryReferences(source, owner,[{...target, sha256:hash(line)}])).rejects.toThrow("task_history_unavailable");
  } finally { read.mockRestore(); }
});

it("re-reads the selected committed message, rejecting stale identity, missing records and inherited archive changes", async () => {
  const { resolveTaskHistoryReferences } = await import("../src/internal/utility/task-session/task-history.js");
  const { source, rows } = fixture();
  const ref = { ...target, sha256: hash(line) };
  const resolve = (reference = ref) => resolveTaskHistoryReferences(source, owner, [reference]);
  expect((await resolve())[0]).toMatchObject({ ...target, excerpt: line.slice(0, 2000), sha256: hash(line) });
  await expect(resolve({ ...ref, task_session_id: foreign })).rejects.toThrow();
  await expect(resolve({ ...ref, sha256: "0".repeat(64) })).rejects.toThrow();
  const inherited = { ...source, inheritedArchive: async (task: {task_session_id:string}) => task.task_session_id === other ? now : undefined };
  await expect(resolveTaskHistoryReferences(inherited, owner, [ref])).rejects.toThrow();
  await expect(resolveTaskHistoryReferences(inherited, owner, [{ ...ref, include_archived: true }])).resolves.toMatchObject([{ archived: true }]);
  rows.get(other)![1] = user(line + "改");
  await expect(resolve()).rejects.toThrow();
  rows.delete(other);
  await expect(resolve()).rejects.toThrow();
});

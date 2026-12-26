import {recordFileName,writeAgentRecord} from "../src/agent-record-file.js";
import { AgentRecordParseCache, listAgentRecords } from "../src/agent-record-file.js";
import { chmod, mkdtemp, rm,readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  taskSessionSchema,
  type TaskSessionId,
  type TaskSessionV1,
} from "@onepix/domain";
import {
  FileTaskConversationStore,
  FileTaskSessionStore,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "onepix-task-sessions-"));
});

afterEach(async () => {
  await chmod(root, 0o700).catch(() => undefined);
  await rm(root, { force: true, recursive: true });
});

function session(
  suffix: string,
  title: string,
  updatedAt: string,
): TaskSessionV1 {
  return taskSessionSchema.parse({
    agent_session_ids: [],
    created_at: "2026-09-02T00:00:00.000Z",
    display_title: title,
    kind: "agent",
    output_policy: "global",
    phase: "draft",
    revision: 0,
    run_task_ids: [],
    schema_version: 1,
    task_session_id: `task_session_${suffix.repeat(26)}`,
    updated_at: updatedAt,
  });
}

describe("FileTaskSessionStore", () => {
  it("filters archive membership before paging without removing archived sessions from ownership scans", async () => {
    const store = new FileTaskSessionStore(root);
    const first = {...session("a", "木木 第一集", "2026-09-05T00:00:00Z"), archived_at: "2026-09-06T00:00:00Z"};
    const second = {...session("b", "木木 第二集", "2026-09-03T00:00:00Z"), archived_at: "2026-09-07T00:00:00Z"};
    const other = session("c", "木木 第三集", "2026-09-04T00:00:00Z");
    for (const row of [first, second, other]) expect(await store.save(row, null)).toBe(true);
    const reopened = new FileTaskSessionStore(root);
    expect((await reopened.list()).items).toHaveLength(3);
    expect((await reopened.list({archived: false})).items).toEqual([other]);
    const query = {archived: true, search: "木木", project_id: null, limit: 1};
    const page = await reopened.list(query);
    expect(page.items).toEqual([second]);
    expect((await reopened.list({...query, cursor: page.next_cursor!})).items).toEqual([first]);
    expect((await reopened.list({...query, search: first.task_session_id})).items).toEqual([first]);
  });
  it("reuses verified record decoding while seeing cross-instance updates and tampering", async () => {
    const first = new FileTaskSessionStore(root);
    const second = new FileTaskSessionStore(root);
    const initial = session("f", "Original", "2026-09-02T00:00:00Z");
    await first.save(initial, null);
    let decodes = 0;
    const parse = (value: unknown) => { decodes += 1; return taskSessionSchema.parse(value); };
    const cache = new AgentRecordParseCache<TaskSessionV1>();
    const list = () => listAgentRecords(root, "task-sessions", parse, value => value.task_session_id, undefined, cache);
    expect((await list())[0]?.display_title).toBe("Original");
    expect((await list())[0]?.display_title).toBe("Original");
    expect(decodes).toBe(1);
    await second.save({ ...initial, revision: 1, display_title: "Changed" }, 0);
    expect((await list())[0]?.display_title).toBe("Changed");
    expect(decodes).toBe(2);
    const file = join(root, "task-sessions", recordFileName(initial.task_session_id));
    const { writeFile } = await import("node:fs/promises");
    const corrupt = JSON.parse(await readFile(file, "utf8"));
    corrupt.record.display_title = "Forged";
    await writeFile(file, JSON.stringify(corrupt));
    await expect(list()).rejects.toThrow();
    expect(decodes).toBe(2);
  });
  it("preserves the original task JSON as immutable history on an actual composition replacement",async()=>{
    const store=new FileTaskSessionStore(root),original={...session("a","Film","2026-09-02T00:00:00Z"),agent_composition:{context_documents:[{document_id:"old-source",display_label:"old.md"}],selected_skills:[]}};
    expect(await store.save(original,null)).toBe(true);
    const current=taskSessionSchema.parse({...original,revision:1,agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[]}}});
    expect(await store.save(current,0)).toBe(true);
    const saved=JSON.parse(await readFile(join(root,"task-session-composition-history",recordFileName(`${original.task_session_id}.revision.0`)),"utf8"));
    expect(saved.record).toEqual(original);
    expect((await store.get(original.task_session_id))!.agent_composition).toEqual(current.agent_composition);
  });

  it("fails closed on conflicting history without overwriting the original task or prior snapshot",async()=>{
    const store=new FileTaskSessionStore(root),original={...session("b","Film","2026-09-02T00:00:00Z"),agent_composition:{context_documents:[{document_id:"old-source",display_label:"old.md"}],selected_skills:[]}};
    await store.save(original,null);const conflicting={...original,display_title:"Different original"};
    await writeAgentRecord(root,"task-session-composition-history",`${original.task_session_id}.revision.0`,conflicting);
    const current=taskSessionSchema.parse({...original,revision:1,agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[]}}});
    await expect(store.save(current,0)).rejects.toMatchObject({code:"composition_history_conflict"});
    expect(await store.get(original.task_session_id)).toEqual(original);
    const preserved=JSON.parse(await readFile(join(root,"task-session-composition-history",recordFileName(`${original.task_session_id}.revision.0`)),"utf8"));expect(preserved.record).toEqual(conflicting);
  });
  it("enforces compare-and-swap across store instances", async () => {
    const first = new FileTaskSessionStore(root);
    const second = new FileTaskSessionStore(root);
    const initial = session("a", "兔子短片", "2026-09-02T00:00:00.000Z");
    const updated = taskSessionSchema.parse({
      ...initial,
      display_title: "兔子短片 v2",
      revision: 1,
      updated_at: "2026-09-02T00:00:01.000Z",
    });

    await expect(first.save(initial, null)).resolves.toBe(true);
    await expect(Promise.all([
      first.save(updated, 0),
      second.save(updated, 0),
    ])).resolves.toEqual(expect.arrayContaining([true, false]));
    await expect(second.get(initial.task_session_id)).resolves.toEqual(updated);
  });

  it("filters the complete search projection before cursor pagination", async () => {
    const sessions = new FileTaskSessionStore(root);
    const conversations = new FileTaskConversationStore(root);
    const oldest = session("a", "普通任务", "2026-09-02T00:00:01.000Z");
    const newest = session("b", "海报", "2026-09-02T00:00:03.000Z");
    const middle = session("c", "兔子短片", "2026-09-02T00:00:02.000Z");
    await sessions.save(oldest, null);
    await sessions.save(newest, null);
    await sessions.save(middle, null);
    await conversations.append({
      event_id: `task_session_event_${"d".repeat(26)}`,
      payload: { message: "再做一版兔子动画", type: "user.message" },
      schema_version: 1,
      sequence: 0,
      task_session_id: oldest.task_session_id,
      timestamp: "2026-09-02T00:00:04.000Z",
    }, null);

    await expect(sessions.list({ limit: 1, search: "兔子" })).resolves.toEqual({
      items: [middle],
      next_cursor: middle.task_session_id,
    });
    await expect(sessions.list({
      cursor: middle.task_session_id,
      limit: 1,
      search: "兔子",
    })).resolves.toEqual({ items: [oldest] });
  });

  it("rejects stale saves and invalid identifiers without mutating storage", async () => {
    const store = new FileTaskSessionStore(root);
    const initial = session("a", "兔子短片", "2026-09-02T00:00:00.000Z");
    await store.save(initial, null);

    await expect(store.save({ ...initial, revision: 1 }, 4)).resolves.toBe(false);
    await expect(store.get("../../escape" as TaskSessionId)).rejects.toThrow(
      "invalid_identifier",
    );
  });
});

it("commits session deletion as a minimal durable receipt that retires old asset references across restart",async()=>{
 const {FileAssetReferenceStore}=await import("../src/asset-reference-store.js"),{assetAdoptionFixture}=await import("../../application/test/asset-adoption-fixture.js");
 const references=new FileAssetReferenceStore(root),fixture=assetAdoptionFixture(),task=fixture.request.target_task_id,initial={...session("z","Asset consumer","2026-10-28T00:00:00Z"),run_task_ids:[task]},store=new FileTaskSessionStore(root);
 await store.save(initial,null);await references.addEdges([{id:"session_asset",from:{kind:"work",id:"work",scope:{kind:"global"},task_id:task},to:fixture.publication.version,relation:"selected"}]);
 expect(await store.remove(initial.task_session_id,1)).toBe(false);expect((await references.forVersion(fixture.publication.version)).length).toBe(1);
 expect(await store.remove(initial.task_session_id,0)).toBe(true);expect(await new FileTaskSessionStore(root).get(initial.task_session_id)).toBeUndefined();expect((await new FileTaskSessionStore(root).list()).items).toEqual([]);
 expect(await new FileAssetReferenceStore(root).forVersion(fixture.publication.version)).toEqual([]);await expect(references.addEdges([{id:"late_session_ref",from:{kind:"work",id:"work",scope:{kind:"global"},task_id:task},to:fixture.publication.version,relation:"selected"}])).rejects.toThrow("task_deleted");
 expect(await new FileTaskSessionStore(root).save(initial,null)).toBe(false);
});

import { sourcePage } from "../../agent-contracts/test/creation-source-fixture.js";
import { catalogFixture } from "../../agent-contracts/test/creation-catalog-fixture.js";
import { utimes, stat, link, mkdtemp, readFile, rename, rm, unlink, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promises as filesystem } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { creationAppliedResourceProof, creationJournalEventSchema } from "@onepix/agent-contracts";
import { FileCreationJournalStore } from "../src/creation-journal-store.js";
import { recordFileName, withAgentRecordLease } from "../src/agent-record-file.js";
import * as records from "../src/agent-record-file.js";
import type {DirectoryIdentityToken} from "../src/atomic-json.js";
const task = `task_session_${"a".repeat(26)}`;
const ns = "creation-journals-v2";
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
async function setup() { const root = await mkdtemp(join(tmpdir(), "creation-journal-")); roots.push(root); return { root, store: new FileCreationJournalStore(root) }; }
const event = (sequence: number, payload: unknown, id = `event:${sequence}`) => creationJournalEventSchema.parse({ schema_version: 2, task_session_id: task, event_id: id, sequence, timestamp: "2026-09-07T00:00:00Z", document_revision: 1, stage: "brief", payload });
const message = (sequence: number, text = "hello", id?: string) => event(sequence, { type: "user.message", text }, id);
const path = (root: string, sequence: number) => join(root, ns, recordFileName(`${task}:event:${sequence}`));
const headPath = (root: string) => join(root, ns, recordFileName(`${task}:head`));
it("publishes the head and its immutable events in a single verified snapshot", async () => {
 const {store,root}=await setup();
 expect(await store.snapshot(task)).toEqual({head:undefined,events:[]});
 await store.append(message(0),null);
 const first=await store.snapshot(task);
 expect(first.head?.event_count).toBe(1);
 expect(Object.isFrozen(first.events)).toBe(true);
 expect(Object.isFrozen(first.events[0]?.payload)).toBe(true);
 first.head!.revision=77;
 await store.append(message(1),1);
 expect(first.events).toHaveLength(1);
 const next=await store.snapshot(task);
 expect(next.head?.revision).toBe(2);
 expect(next.events).toHaveLength(2);
 await unlink(path(root,0));
 await expect(store.snapshot(task)).rejects.toMatchObject({code:"journal_committed_event_missing"});
});

it("checks collaboration transitions, model reservations and original delegation on every guarded replay", async () => {
  const lane = {continuation_id:"run:1"};
  const action = {...lane,action_event_id:"event:3",operation_id:"op:1"};
  const progress = (index:number,status:string) => event(index,{type:"collaboration.progress",...action,
    progress:{role:"director",round:1,status,task:"Check pacing",tools:[]}});
  async function begin(id:string) {
    const f = await setup();
    await f.store.append(event(0,{type:"continuation.start",...lane,model_call_limit:2,tool_call_limit:1}),null);
    await f.store.append(event(1,{type:"model.request",...lane,resource_catalog:catalogFixture(),applied_resources:[]}),1);
    await f.store.append(event(2,{type:"model.decision",...lane,request_event_id:"event:1",decision:{schema_version:2,type:"command",
      assistant_message:"Review",tool:{id,version:"1.0.0"},input:{roles:["director"]}}}),2);
    await f.store.append(event(3,{type:"action.intent",...lane,decision_event_id:"event:2",operation_id:action.operation_id}),3);
    return f;
  }
  const invalid = {code:"journal_transition_invalid"};
  const other = await begin("assets.query");
  await expect(other.store.append(progress(4,"queued"),4)).rejects.toMatchObject(invalid);
  const {root,store} = await begin("creation.review.delegate");
  await expect(store.append(progress(4,"running"),4)).rejects.toMatchObject(invalid);
  await store.append(progress(4,"queued"),4);
  for (const status of ["queued","running","succeeded"]) await expect(store.append(progress(5,status),5)).rejects.toMatchObject(invalid);
  await store.append(event(5,{type:"auxiliary.model.reserve",...action,call:{auxiliary_task_id:`task_${"b".repeat(26)}`,
    evaluation_operation_id:"resource_operation_fixture",call_id:"review_0",authorization_digest:"a".repeat(64),
    model_digest:"b".repeat(64),request_digest:"c".repeat(64)}}),5);
  await store.append(progress(6,"running"),6);
  await expect(store.append(progress(7,"running"),7)).rejects.toMatchObject(invalid);
  const reopened = new FileCreationJournalStore(root);
  await reopened.append(progress(7,"interrupted"),7);
  await expect(reopened.append(progress(8,"succeeded"),8)).rejects.toMatchObject(invalid);
  await reopened.append(event(8,{type:"action.observation",...action,status:"failed",output:{}}),8);
  await expect(reopened.append(progress(9,"queued"),9)).rejects.toMatchObject(invalid);
  expect((await reopened.readHead(task))?.continuation).toMatchObject({model_calls:2,tool_calls:1});
});
it("requires the latest original user before admitting a planning observation and retains its binding on replay",async()=>{
 const {root,store}=await setup();
 const payload={type:"planning.observation",operation_id:"failed-plan",agent_session_id:`agt_${"a".repeat(32)}`,user_message_event_id:"event:0",code:"invalid_model_output",retryable:true,diagnostic:{schema_version:1,stage:"plan_validation",reason:"model_output_schema_mismatch"}};
 await expect(store.append(event(0,payload),null)).rejects.toMatchObject({code:"journal_transition_invalid"});
 await store.append(message(0,"Original creation"),null);await store.append(event(1,{type:"control.notice",text:"Host status"}),1);
 await expect(store.append(event(2,{...payload,user_message_event_id:"event:1"}),2)).rejects.toMatchObject({code:"journal_transition_invalid"});
 await expect(store.append({...event(2,payload),document_revision:0},2)).rejects.toMatchObject({code:"journal_transition_invalid"});
 const saved=await store.append(event(2,payload),2);expect(saved.appended).toBe(true);
 await store.append(message(3,"A newer user decision"),3);
 await expect(store.append(event(4,payload),4)).rejects.toMatchObject({code:"journal_transition_invalid"});
 expect((await new FileCreationJournalStore(root).page(task)).items[2]?.payload).toEqual(payload);
 expect((await new FileCreationJournalStore(root).append(event(2,payload),2)).appended).toBe(false);
});
it("binds idle chat replies to their exact original question without changing the creation cursor",async()=>{
 const {root,store}=await setup();
 await store.append(event(0,{type:"continuation.start",continuation_id:"run:1",model_call_limit:4,tool_call_limit:4}),null);
 await store.append(event(1,{type:"continuation.cancel",continuation_id:"run:1",reason:"user_cancelled"}),1);
 const stopped=(await store.readHead(task))!.continuation;
 await store.append(message(2,"Original creation request"),2);
 await store.append(event(3,{type:"recovery.chat.message",text:"Why did the run stop?"}),3);
 await store.append(event(4,{type:"recovery.chat.message",text:"Which version was saved?"}),4);
 const reply={type:"recovery.chat.reply",message_event_id:"event:3",text:"The original export stopped."};
 for(const message_event_id of ["absent","event:2","event:5"]){
  await expect(store.append(event(5,{...reply,message_event_id}),5)).rejects.toMatchObject({code:"journal_transition_invalid"});
 }
 await expect(store.append({...event(5,reply),document_revision:2},5)).rejects.toMatchObject({code:"journal_transition_invalid"});
 await expect(store.append({...event(5,reply),stage:"final"},5)).rejects.toMatchObject({code:"journal_transition_invalid"});
 await store.append(event(5,reply),5);
 await expect(store.append(event(6,reply),6)).rejects.toMatchObject({code:"journal_transition_invalid"});
 const reopened=new FileCreationJournalStore(root);
 expect((await reopened.readHead(task))?.continuation).toEqual(stopped);
 expect((await reopened.page(task)).items.at(-1)?.payload).toEqual(reply);
 expect((await reopened.append(event(5,reply),5)).appended).toBe(false);
});
it("requires an actual same-snapshot user grant to supersede a maintenance conversation",async()=>{
 const {store}=await setup();
 await store.append(event(0,{type:"continuation.start",continuation_id:"run:1",model_call_limit:4,tool_call_limit:4}),null);
 await store.append(message(1,"Original maintenance"),1);
 await store.append(event(2,{type:"conversation.start",continuation_id:"run:1",conversation_id:"old",binding:{message_event_id:"event:1",message_sequence:1,message_digest:"a".repeat(64),state_revision:1,work_digest:"a".repeat(64),scope_digest:"a".repeat(64),review_digest:"a".repeat(64),policy_digest:"a".repeat(64),model_digest:"a".repeat(64),phase:"awaiting_review"}}),2);
 await store.append(message(3,"Current maintenance"),3);
 const payload={type:"conversation.finish",continuation_id:"run:1",conversation_id:"old",reason:"context_changed",superseded_by:{event_id:"event:3",sequence:3}};
 for(const proof of [{event_id:"absent",sequence:3},{event_id:"event:3",sequence:2}])await expect(store.append(event(4,{...payload,superseded_by:proof}),4)).rejects.toMatchObject({code:"journal_transition_invalid"});
 await expect(store.append({...event(4,payload),document_revision:2},4)).rejects.toMatchObject({code:"journal_transition_invalid"});
 await store.append(event(4,payload),4);
 expect((await store.readHead(task))?.continuation).toMatchObject({consumed_conversations:["event:1"],model_call_limit:4});
 expect((await store.readHead(task))?.continuation?.conversation).toBeUndefined();
});
describe("guarded creator journal", () => {
  it("compares and swaps concurrently; identical replay wins with stale revision but changed IDs conflict", async () => {
    const { root, store } = await setup();
    const results = await Promise.allSettled([store.append(message(0), null), new FileCreationJournalStore(root).append(message(0, "other", "other"), null)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const committed = (await store.page(task)).items[0]!;
    expect((await store.append(committed, null)).appended).toBe(false);
    await expect(store.append({ ...committed, payload: { type: "user.message", text: "changed" } }, null)).rejects.toMatchObject({ code: "journal_id_conflict" });
    expect((await store.readHead(task))?.revision).toBe(1);
  });
  it("stores more than 1 MiB of cumulative history with ordered bounded pages", async () => {
    const { store } = await setup();
    for (let i = 0; i < 6; i++) await store.append(message(i, "界".repeat(65000)), i === 0 ? null : i);
    const first = await store.page(task, { limit: 2 });
    expect(first.items.map((e) => e.sequence)).toEqual([0, 1]);
    expect(first.next_cursor).toBe(1);
    expect((await store.page(task, { after_sequence: 1, limit: 4 })).items.map((e) => e.sequence)).toEqual([2, 3, 4, 5]);
  });
  it("hides unpublished events and replaces their orphan slots under the lease", async () => {
    const { root, store } = await setup();
    await store.append(message(0), null);
    const head = await readFile(headPath(root));
    await store.append(message(1, "interrupted"), 1);
    await writeFile(headPath(root), head);
    expect((await store.page(task)).items).toHaveLength(1);
    await store.append(message(1, "replacement", "replacement"), 1);
    expect((await store.page(task)).items[1]?.payload).toEqual({ type: "user.message", text: "replacement" });
  });
  it("detaches input before waiting on the record lease", async () => {
    const { root, store } = await setup();
    let release!: () => void; let locked!: () => void;
    const acquired = new Promise<void>((r) => { locked = r; });
    const lock = withAgentRecordLease(root, ns, task, async () => { locked(); await new Promise<void>((r) => { release = r; }); });
    await acquired;
    const input = message(0);
    const pending = store.append(input, null);
    if (input.payload.type === "user.message") input.payload.text = "mutated";
    release(); await lock; await pending;
    expect((await store.page(task)).items[0]?.payload).toEqual({ type: "user.message", text: "hello" });
  });
  it("distinguishes missing journal from missing or corrupt committed records", async () => {
    const { root, store } = await setup();
    expect(await store.readHead(task)).toBeUndefined();
    await store.append(message(0), null);
    await unlink(path(root, 0));
    await expect(store.page(task)).rejects.toMatchObject({ code: "journal_committed_event_missing" });
    const second = await setup();
    await second.store.append(message(0), null);
    await writeFile(path(second.root, 0), "{broken");
    await expect(second.store.page(task)).rejects.toMatchObject({ code: "record_quarantined" });
  });
  it.each(["exact", "repeated-quarantine", "conflict", "tampered", "foreign", "broken-link", "wrong-head", "hardlink", "symlink"] as const)(
    "recovers only the unique original quarantined committed event after authenticating history (%s)", async mode => {
      const { root, store } = await setup();
      const continuation_id = "older-host";
      await store.append(event(0, { type: "continuation.start", continuation_id, model_call_limit: 3, tool_call_limit: 1 }), null);
      await store.append(event(1, { type: "model.request", continuation_id, resource_catalog: catalogFixture(), applied_resources: [] }), 1);
      const failure = event(2, {
        type: "model.failure", continuation_id, request_event_id: "event:1", message: "Request rejected", provider_phase: "configure",
      });
      await store.append(failure, 2);
      const { head } = await store.append(event(3, { type: "continuation.yield", continuation_id, reason: "model_request_failed" }), 3);
      const original = path(root, 2);
      const quarantined = original + ".101.0.bad";
      const bytes = await readFile(original);
      if (mode === "foreign") {
        await records.writeAgentRecord(root, ns, `${task}:event:2`, { ...failure, task_session_id: `task_session_${"b".repeat(26)}` });
      } else if (mode === "broken-link") {
        await records.writeAgentRecord(root, ns, `${task}:event:2`, { ...failure, payload: { ...failure.payload, request_event_id: "other-request" } });
      } else if (mode === "wrong-head") {
        await records.writeAgentRecord(root, ns, `${task}:head`, { ...head, continuation: { ...head.continuation, model_call_limit: 2 } });
      }
      await rename(original, quarantined);
      if (mode === "conflict") {
        await records.writeAgentRecord(root, ns, `${task}:event:2`, { ...failure, payload: { ...failure.payload, message: "Different failure" } });
        await rename(original, original + ".102.0.bad");
      }
      if (mode === "tampered") await writeFile(quarantined, bytes.toString().replace("Request rejected", "Different message"));
      if (mode === "hardlink") await link(quarantined, join(root, "linked-event"));
      if (mode === "symlink") {
        const outside = join(root, "outside-namespace");
        await rename(quarantined, outside);
        await symlink(outside, quarantined);
      }
      if (mode === "exact" || mode === "repeated-quarantine") {
        expect((await new FileCreationJournalStore(root).page(task)).items[2]).toEqual(failure);
        expect(await readFile(original)).toEqual(bytes);
        expect(await readFile(quarantined)).toEqual(bytes);
        if (mode === "repeated-quarantine") {
          await rename(original, original + ".102.0.bad");
          expect((await store.page(task)).items[2]).toEqual(failure);
          expect(await readFile(original + ".102.0.bad")).toEqual(bytes);
          expect(await readFile(original)).toEqual(bytes);
        }
        expect((await store.append(message(4), 4)).head.revision).toBe(5);
      } else {
        await expect(store.readHead(task)).rejects.toThrow();
        await expect(readFile(original)).rejects.toMatchObject({ code: "ENOENT" });
        expect((await readFile(quarantined)).length).toBeGreaterThan(0);
      }
    },
  );
  it.each(["future", "malformed"] as const)("keeps only a well-formed failure with an unknown diagnostic field in place (%s)", async mode => {
    const { root, store } = await setup();
    const continuation_id = "future-diagnostic";
    await store.append(event(0, { type: "continuation.start", continuation_id, model_call_limit: 2, tool_call_limit: 1 }), null);
    await store.append(event(1, { type: "model.request", continuation_id, resource_catalog: catalogFixture(), applied_resources: [] }), 1);
    const failure = event(2, { type: "model.failure", continuation_id, request_event_id: "event:1", message: "Rejected" });
    await store.append(failure, 2);
    const payload = { ...failure.payload, future_diagnostic: "new value", ...(mode === "malformed" ? { request_event_id: 7 } : {}) };
    await records.writeAgentRecord(root, ns, `${task}:event:2`, { ...failure, payload });
    const original = path(root, 2);
    const before = await readFile(original);
    if (mode === "future") {
      await expect(store.page(task)).rejects.toMatchObject({ code: "journal_committed_history_invalid" });
      expect(await readFile(original)).toEqual(before);
    } else {
      await expect(store.page(task)).rejects.toMatchObject({ code: "record_quarantined" });
      await expect(readFile(original)).rejects.toMatchObject({ code: "ENOENT" });
    }
  });
  it("rejects traversal and symlink namespace escapes", async () => {
    const { root, store } = await setup();
    await expect(store.page("../escape")).rejects.toThrow();
    const outside = await setup();
    await symlink(outside.root, join(root, ns));
    await expect(store.append(message(0), null)).rejects.toThrow();
  });
  it("retains admitted decision and exact action reference with budgets across restart", async () => {
    const { root, store } = await setup();
    const payloads = [
      { type: "continuation.start", continuation_id: "run:1", model_call_limit: 2, tool_call_limit: 1 },
      { type: "model.request", continuation_id: "run:1", resource_catalog: catalogFixture(5), applied_resources: [creationAppliedResourceProof(sourcePage())], resource_context_issues: [] },
      { type: "model.decision", continuation_id: "run:1", request_event_id: "event:1", decision: { schema_version: 2, type: "command", assistant_message: "go", tool: { id: "test.tool", version: "1.0.0" }, input: { prompt: "exact" } } },
      { type: "action.intent", continuation_id: "run:1", decision_event_id: "event:2", operation_id: "operation:original" },
    ];
    for (const [i, payload] of payloads.entries()) await store.append(event(i, payload), i === 0 ? null : i);
    const restarted = new FileCreationJournalStore(root);
    expect((await restarted.readHead(task))?.continuation).toMatchObject({ model_calls: 1, tool_calls: 1, active_action: { operation_id: "operation:original", decision_event_id: "event:2" } });
    expect((await restarted.page(task)).items.map((e) => e.payload)).toEqual(payloads);
  });
});
it("keeps a corrupt head fail-closed across repeated reads and attempted replacement", async () => {
  const { root, store } = await setup();
  await store.append(message(0), null);
  await writeFile(headPath(root), "{broken");
  await expect(store.readHead(task)).rejects.toThrow();
  await expect(new FileCreationJournalStore(root).readHead(task)).rejects.toThrow();
  await expect(store.append(message(0, "replacement"), null)).rejects.toThrow();
});
it("rejects oversized publication explicitly before creating any committed head", async () => {
  const { store } = await setup();
  const huge = { ...message(0), payload: { type: "user.message" as const, text: "x".repeat(1_048_576) } };
  await expect(store.append(huge, null)).rejects.toMatchObject({ code: "journal_event_too_large" });
  expect(await store.readHead(task)).toBeUndefined();
});
it("preserves unknown request on restart and does not allow a second call or silent replacement", async () => {
  const { root, store } = await setup();
  await store.append(event(0, { type: "continuation.start", continuation_id: "run:1", model_call_limit: 3, tool_call_limit: 2 }), null);
  const request = event(1, { type: "model.request", continuation_id: "run:1", resource_catalog: catalogFixture(), applied_resources: [] });
  await store.append(request, 1);
  const restarted = new FileCreationJournalStore(root);
  expect((await restarted.append(request, 1)).appended).toBe(false);
  expect((await restarted.readHead(task))?.continuation).toMatchObject({ model_calls: 1, active_request: { status: "unknown" } });
  await expect(restarted.append(event(2, request.payload), 2)).rejects.toThrow();
  await expect(restarted.append(event(2, { type: "continuation.start", continuation_id: "run:2", model_call_limit: 3, tool_call_limit: 2 }), 2)).rejects.toThrow();
});
it("preflights deeply nested caller data before canonical serialization and never invokes accessors", async () => {
  const { store } = await setup();
  let nested: unknown = null;
  for (let i = 0; i < 10000; i++) nested = { next: nested };
  const input = { ...message(0), unexpected: nested };
  await expect(store.append(input, null)).rejects.toMatchObject({ code: "journal_invalid" });
  let reads = 0;
  const accessor = { ...message(0), get unexpected() { reads++; return "never"; } };
  await expect(store.append(accessor, null)).rejects.toMatchObject({ code: "journal_invalid" });
  expect(reads).toBe(0);
});
it("returns the original replay head after later events without rewriting immutable committed records", async () => {
  const { root, store } = await setup();
  const original = await store.append(message(0), null);
  const bytes = await readFile(path(root, 0));
  await store.append(message(1), 1);
  expect(await store.append(message(0), null)).toEqual({ ...original, appended: false });
  expect(await readFile(path(root, 0))).toEqual(bytes);
  expect((await store.readHead(task))?.revision).toBe(2);
});
it("recovers an identical uncommitted append and rejects reuse of an older continuation ID", async () => {
  const { root, store } = await setup();
  const start = (sequence: number, run: string) => event(sequence, { type: "continuation.start", continuation_id: run, model_call_limit: 1, tool_call_limit: 0 });
  await store.append(start(0, "run:1"), null);
  const bytes = await readFile(headPath(root));
  const ended = event(1, { type: "continuation.finish", continuation_id: "run:1", reason: "done" });
  await store.append(ended, 1);
  await writeFile(headPath(root), bytes);
  expect((await store.append(ended, 1)).head.revision).toBe(2);
  await store.append(start(2, "run:2"), 2);
  await store.append(event(3, { type: "continuation.finish", continuation_id: "run:2", reason: "done" }), 3);
  await expect(store.append(start(4, "run:1"), 4)).rejects.toMatchObject({ code: "journal_id_conflict" });
});
it("restarts between completed review submission and assistant preview publication without re-execution", async () => {
  const { root, store } = await setup();
  const payloads = [
    { type: "continuation.start", continuation_id: "run:1", model_call_limit: 2, tool_call_limit: 1 },
    { type: "model.request", continuation_id: "run:1", resource_catalog: catalogFixture(), applied_resources: [] },
    { type: "model.decision", continuation_id: "run:1", request_event_id: "event:1", decision: { schema_version: 2, type: "submit_review", assistant_message: "Please review", stage: "brief", document_revision: 1, artifacts: [], summary: "Brief ready" } },
    { type: "action.intent", continuation_id: "run:1", decision_event_id: "event:2", operation_id: "review:1" },
    { type: "application.receipt", continuation_id: "run:1", action_event_id: "event:3", operation_id: "review:1", receipt_revision: 2 },
    { type: "action.observation", continuation_id: "run:1", action_event_id: "event:3", operation_id: "review:1", status: "succeeded", output: null },
  ];
  for (const [i, payload] of payloads.entries()) await store.append(event(i, payload), i === 0 ? null : i);
  const restarted = new FileCreationJournalStore(root);
  expect((await restarted.readHead(task))?.continuation?.active_decision).toMatchObject({ event_id: "event:2", action_status: "completed" });
  await expect(restarted.append(event(6, payloads[1]), 6)).rejects.toThrow();
  await expect(restarted.append(event(6, { ...payloads[3], operation_id: "duplicate" }), 6)).rejects.toThrow();
  const response = event(6, { type: "assistant.response", continuation_id: "run:1", decision_event_id: "event:2", text: "Please review", verified_previews: [{ schema_version: 1, task_id: "render-task", id: `art_${"b".repeat(26)}`, digest: "c".repeat(64), kind: "image" }] });
  await restarted.append(response, 6);
  await restarted.append(event(7, { type: "continuation.yield", continuation_id: "run:1", reason: "application awaiting review" }), 7);
  expect((await restarted.page(task, { after_sequence: 5 })).items[0]).toEqual(response);
  expect((await restarted.readHead(task))?.continuation).toMatchObject({ status: "yielded", model_calls: 1, tool_calls: 1 });
});
it("streams committed ordered detached events and excludes an unpublished tail", async () => {
  const { root, store } = await setup(); await store.append(message(0), null);
  const head = await readFile(headPath(root)); await store.append(message(1, "orphan"), 1); await writeFile(headPath(root), head);
  const texts: string[] = [];
  await store.visit(task, event => {
    if (event.payload.type !== "user.message") return;
    texts.push(event.payload.text);
    try { event.payload.text = "visitor mutation"; } catch { /* immutable projection */ }
  });
  expect(texts).toEqual(["hello"]);
  expect((await store.page(task)).items[0]!.payload).toEqual({ type: "user.message", text: "hello" });
});
it("fails a streaming collection when later committed history is missing", async () => {
  const { root, store } = await setup(); await store.append(message(0), null); await store.append(message(1), 1);
  await unlink(path(root, 1));
  await expect(store.visit(task, () => {})).rejects.toMatchObject({ code: "journal_committed_event_missing" });
});


it("[agent-perf] limits asynchronous identity probes without blocking the main thread",async()=>{
 const {root,store}=await setup();
 for(let i=0;i<20;i++)await store.append(message(i),i||null);
 await store.readHead(task);
 const files=new Set(Array.from({length:20},(_,i)=>path(root,i)));
 const original=filesystem.lstat;
 let active=0,peak=0,checked=0;
 const probe=vi.spyOn(filesystem,"lstat").mockImplementation((async(...args:Parameters<typeof original>)=>{
  if(!files.has(String(args[0])))return original(...args);
  peak=Math.max(++active,peak);
  try {return await original(...args);} finally {active--;checked++;}
 }) as typeof original);
 try {
  expect((await store.readHead(task))?.event_count).toBe(20);
  expect(checked).toBe(20);
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThanOrEqual(16);
  expect(active).toBe(0);
 } finally {probe.mockRestore();}
});

it("pins the journal directory across both optimistic head reads",async()=>{
 const {root,store}=await setup(), alternate=await setup();
 await store.append(message(0),null);
 await store.snapshot(task);
 await alternate.store.append(message(0,"changed directory"),null);
 await writeFile(headPath(alternate.root),await readFile(headPath(root)));
 let heads=0;
 const original=records.readAgentRecord;
 const spy=vi.spyOn(records,"readAgentRecord").mockImplementation(async<T>(dir:string,namespace:string,id:string,parse:(record:unknown)=>T,key:(record:T)=>string,expected?:DirectoryIdentityToken):Promise<T|undefined>=>{
  if(id.endsWith(":head")&&++heads===2){
   await rename(join(root,ns),join(root,"saved"));
   await rename(join(alternate.root,ns),join(root,ns));
  }
  return original(dir,namespace,id,parse,key,expected);
 });
 try {
  await expect(store.snapshot(task)).rejects.toThrow();
  expect(heads).toBe(2);
 } finally { spy.mockRestore(); }
});

it("enforces projection limits before visiting a cold or warm prefix",async()=>{
 const {store}=await setup();
 await store.append(message(0),null);
 const read=vi.spyOn(records,"readAgentRecord");
 const limit={maxEvents:0,error:"caller_limit"};
 try {
  await expect(store.snapshot(task,limit)).rejects.toThrow("caller_limit");
  expect(read.mock.calls.filter(([, ,key])=>key.includes(":event:"))).toHaveLength(0);
  await store.snapshot(task);
  await expect(store.snapshot(task,limit)).rejects.toThrow("caller_limit");
  expect((await store.snapshot(task,{...limit,maxEvents:1})).events).toHaveLength(1);
 } finally {read.mockRestore();}
});

it("[agent-perf] reuses only a verified prefix, including an append from a different store", async()=>{
 const {root,store}=await setup();
 for(let i=0;i<12;i++) await store.append(message(i),i||null);
 await store.readHead(task);
 const reads=vi.spyOn(records,"readAgentRecord");
 const lease=vi.spyOn(records,"withAgentRecordLease");
 const count=()=>reads.mock.calls.filter(args=>args[2].includes(":event:")).length;
 try{
  await store.readHead(task);
  const page=await store.page(task);
  if(page.items[0]?.payload.type==="user.message")page.items[0].payload.text="oops";
  expect((await store.snapshot(task)).events[0]?.payload).toMatchObject({text:"hello"});
  expect(count()).toBe(0);
  expect(lease).not.toHaveBeenCalled();
  await new FileCreationJournalStore(root).append(message(12),12);
  const events:number[]=[];
  await store.visit(task,e=>events.push(e.sequence));
  expect(events).toEqual(Array.from({length:13},(_,i)=>i));
  expect(count()).toBe(1);
  expect((await store.append(message(2),3)).head.event_count).toBe(3);
  await expect(store.append(message(2,"new"),3)).rejects.toMatchObject({code:"journal_id_conflict"});
 }finally{reads.mockRestore();lease.mockRestore();}
});

it.each(["rewrite","missing","link","foreign","head"] as const)("rejects %s after the history checkpoint is warm",async fault=>{
 const {root,store}=await setup();
 for(let i=0;i<10;i++)await store.append(message(i),i||null);
 await store.snapshot(task);
 const original=path(root,3),old=await stat(original);
 const read=await readFile(original,"utf8");
 if(fault==="rewrite"){
  await writeFile(original,read.replace("hello","jello"));
  await utimes(original,old.atime,old.mtime);
 }else if(fault==="missing") await unlink(original);
 else if(fault==="link") await link(original,join(root,"other"));
 else if(fault==="foreign") await writeFile(original,await readFile(path(root,4)));
 else await writeFile(headPath(root),"{invalid");
 await expect(store.readHead(task)).rejects.toThrow();
 await expect(store.append(message(10),10)).rejects.toThrow();
 await expect(readFile(path(root,10))).rejects.toMatchObject({code:"ENOENT"});
});

it("freshly verifies uncached history with bounded overlapping reads and joins them before ordered replay or rejection",async()=>{
 const {root,store}=await setup();
 for(let index=0;index<12;index++)await store.append(message(index),index===0?null:index);
 // Force a cold replay by changing file identity without changing its contents.
 await writeFile(path(root,0),await readFile(path(root,0)));
 const original=records.readAgentRecord;let active=0,peak=0,completed=0;
 const spy=vi.spyOn(records,"readAgentRecord").mockImplementation(async<T>(root:string,namespace:string,id:string,parse:(record:unknown)=>T,key:(record:T)=>string,expected?:DirectoryIdentityToken):Promise<T|undefined>=>{
  if(!id.includes(":event:"))return original(root,namespace,id,parse,key,expected);
  active++;peak=Math.max(peak,active);
  try{return await original(root,namespace,id,parse,key,expected);}
  finally{active--;completed++;}
 });
 try{
  const visited:number[]=[];await store.visit(task,event=>visited.push(event.sequence));
  expect(peak).toBeGreaterThan(1);expect(peak).toBeLessThanOrEqual(8);expect(active).toBe(0);expect(completed).toBe(12);expect(visited).toEqual(Array.from({length:12},(_,i)=>i));
  // A later read must observe disk corruption, never a cached prior validation.
  await writeFile(path(root,0),"{corrupt");completed=0;
  await expect(store.append(message(12),12)).rejects.toMatchObject({code:"record_quarantined"});
  expect(active).toBe(0);expect(completed).toBeGreaterThan(0);
  await expect(readFile(path(root,12))).rejects.toMatchObject({code:"ENOENT"});
 }finally{spy.mockRestore();}
});


it('restores source-bound compaction checkpoint and charged model count from real files',async()=>{
 const {root,store}=await setup();
 await store.append(message(0,'Keep the coat blue'),null);
 await store.append(event(1,{type:'continuation.start',continuation_id:'run:1',model_call_limit:3,tool_call_limit:1}),1);
 await store.append(event(2,{type:'context.compaction.request',continuation_id:'run:1',through_sequence:0,history_digest:'a'.repeat(64),source_count:1}),2);
 await store.append(event(3,{type:'context.compaction.completed',continuation_id:'run:1',request_event_id:'event:2',checkpoint:{schema_version:1,through_sequence:0,history_digest:'a'.repeat(64),source_count:1,summary:{schema_version:1,goal:'Film',requirements:['Keep the coat blue'],decisions:[],open_items:[],next_steps:[]}}}),3);
 const restored=new FileCreationJournalStore(root);
 expect((await restored.readHead(task))!.continuation!.model_calls).toBe(1);
 const events=(await restored.page(task)).items;
 expect(events[0]!.payload).toEqual({type:'user.message',text:'Keep the coat blue'});
 expect(events[3]!.payload).toMatchObject({type:'context.compaction.completed',checkpoint:{summary:{requirements:['Keep the coat blue']}}});
});

it("retains settled unknown compaction evidence across real store restarts until a fresh continuation", async () => {
 const { root, store } = await setup();
 await store.append(message(0, "Keep the coat blue"), null);
 await store.append(event(1, { type: "continuation.start", continuation_id: "run:1", model_call_limit: 3, tool_call_limit: 1 }), 1);
 await store.append(event(2, { type: "context.compaction.request", continuation_id: "run:1", through_sequence: 0, history_digest: "a".repeat(64), source_count: 1 }), 2);
 await store.append(event(3, { type: "context.compaction.failure", continuation_id: "run:1", request_event_id: "event:2", unknown: true, reason: "request_failed" }), 3);
 await store.append(event(4, { type: "continuation.yield", continuation_id: "run:1", reason: "context_compaction_unknown" }), 4);
 const restored = new FileCreationJournalStore(root);
 expect((await restored.readHead(task))!.continuation).toMatchObject({ model_calls: 1, unknown_compaction: { event_id: "event:2", through_sequence: 0, history_digest: "a".repeat(64), source_count: 1 } });
 await restored.append(event(5, { type: "control.notice", text: "Continue" }), 5);
 expect((await new FileCreationJournalStore(root).readHead(task))!.continuation!.unknown_compaction).toBeDefined();
 await restored.append(event(6, { type: "continuation.start", continuation_id: "run:2", model_call_limit: 3, tool_call_limit: 1 }), 6);
 expect((await new FileCreationJournalStore(root).readHead(task))!.continuation!.unknown_compaction).toBeUndefined();
 expect((await restored.page(task)).items[3]!.payload).toMatchObject({ type: "context.compaction.failure", unknown: true, request_event_id: "event:2" });
});

it("appends a terminal cancelled-action reconciliation without changing prior records or reserved accounting",async()=>{
 const {root,store}=await setup(),run={continuation_id:"run:cancel"};
 const payloads=[{type:"continuation.start",...run,model_call_limit:2,tool_call_limit:1,active_time_policy:{schema_version:1,max_active_ms:10000,max_dispatch_ms:10000}},{type:"model.request",...run,resource_catalog:catalogFixture(0),applied_resources:[]},{type:"model.decision",...run,request_event_id:"event:1",decision:{schema_version:2,type:"command",assistant_message:"Open",tool:{id:"browser.open",version:"1.0.0"},input:{url:"https://example.org/"}}},{type:"action.intent",...run,decision_event_id:"event:2",operation_id:"original_operation"},{type:"execution.time.reserve",...run,call_event_id:"event:3",kind:"tool",reserved_ms:10000},{type:"continuation.cancel",...run,reason:"user_cancelled"}];
 for(const [index,payload] of payloads.entries())await store.append(event(index,payload),index===0?null:index);
 const cancelled=await store.readHead(task),old=await Promise.all(payloads.map((_,index)=>readFile(path(root,index))));
 const reconciliation=event(6,{type:"action.reconciliation",...run,action_event_id:"event:3",decision_event_id:"event:2",operation_id:"original_operation",status:"failed",output:{reason:"research_browser_session_unavailable"}});
 const result=await store.append(reconciliation,6);
 expect(result.head.continuation).toEqual(cancelled!.continuation);
 expect(await Promise.all(payloads.map((_,index)=>readFile(path(root,index))))).toEqual(old);
 expect((await new FileCreationJournalStore(root).readHead(task))?.revision).toBe(7);
 expect((await store.append(reconciliation,6)).appended).toBe(false);
 for(const change of [{action_event_id:"foreign"},{decision_event_id:"event:1"},{operation_id:"foreign"},{}])await expect(store.append(event(7,{...reconciliation.payload,...change},`bad:${Object.keys(change)[0]??"duplicate"}`),7)).rejects.toThrow();
});

import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { taskSessionSchema, type ResourceScope } from "@onepix/domain";
import { unwrapResource } from "@onepix/application";
import { FileTaskConversationStore, FileTaskSessionStore, FileResourceOwnerRepository, FileResourceIntentAdmissionStore } from "@onepix/persistence";
import { MemoryResourceOwner, memoryResourceBodySchema } from "@onepix/library-management";
import { canonicalAgentJson } from "../../../../packages/persistence/src/agent-record-file.js";
import { DesktopMemoryEvidence } from "../../src/utility/resources/memory-evidence.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const timestamp = "2026-09-09T00:00:00Z";
const sessionId = `task_session_${"a".repeat(26)}`;
const eventId = `task_session_event_${"b".repeat(26)}`;
const globalScope = { kind: "global" } as const;
const access = (scope: ResourceScope = globalScope) => ({ actor: "agent" as const, task_scope: scope, allow_global: true, allow_global_write: true });
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
async function setup(message: string, scope: ResourceScope = globalScope, assistant = false) {
  const root = await mkdtemp(join(tmpdir(), "onepix-memory-evidence-")); roots.push(root);
  const sessions = new FileTaskSessionStore(root), conversations = new FileTaskConversationStore(root);
  await sessions.save(taskSessionSchema.parse({ schema_version: 1, task_session_id: sessionId, kind: "agent", display_title: "偏好", phase: "draft", revision: 0, created_at: timestamp, updated_at: timestamp, output_policy: scope.kind === "project" ? "project" : "global", ...(scope.kind === "project" ? { project_id: scope.project_id } : {}), agent_session_ids: [], run_task_ids: [] }), null);
  await conversations.append({ schema_version: 1, event_id: eventId, task_session_id: sessionId, sequence: 0, timestamp, payload: assistant ? { type: "assistant.reply", message, decision: "continue", rolling_summary: "Assistant assertion", rolling_summary_revision: 1 } : { type: "user.message", message } }, null);
  const evidence = new DesktopMemoryEvidence({ sessions, conversations });
  const source = { kind: "user_message" as const, task_session_id: sessionId, event_id: eventId, digest: hash(message), excerpt: message };
  return { root, sessions, conversations, evidence, source };
}

it("establishes an exact explicit preference before any video task exists", async () => {
  const test = await setup("请记住：以后不要用大标题。");
  const described = await test.evidence.describe(access(), sessionId, eventId);
  expect(described).toEqual(test.source);
  const source = await test.evidence.resolve(access(), test.source);
  expect(source?.preference).toEqual({ content: "以后不要用大标题。" });
  expect((await test.sessions.get(sessionId))?.run_task_ids).toEqual([]);
  const repository = new FileResourceOwnerRepository({ root: test.root, kind: "memory", body: memoryResourceBodySchema, isSystemId: () => false });
  const owner = new MemoryResourceOwner({ repository, admissions: new FileResourceIntentAdmissionStore({ root: test.root, kind: "memory", body: memoryResourceBodySchema, isSystemId: () => false }), isSystemId: () => false, digests: { digest: async value => hash(canonicalAgentJson(value)) }, evidence: test.evidence });
  const identity = { kind: "memory" as const, id: "titles", scope: globalScope };
  const context = (suffix: string) => ({ ...access(), timestamp, operation_id: `resource_operation_${suffix}` });
  unwrapResource(await owner.mutate(context("save"), { schema_version: 1, action: "create", identity, fields: { name: "标题偏好", summary: "不使用大标题", applicability: { stages: [], tags: [], languages: ["zh"], condition: "" } }, body: { schema_version: 1, preference_key: "titles.large", content: "以后不要用大标题。", basis: "explicit", evidence: [test.source], merged_sources: [] }, reason: "保存用户明确的长期要求" }));
  const saved = unwrapResource(await owner.get(access(), identity))!;
  unwrapResource(await owner.mutate(context("validate"), { schema_version: 1, action: "validate", identity, expected_revision: 0, expected_state_revision: saved.state.state_revision, reason: "核对原始用户对话" }));
  expect(unwrapResource(await owner.get(access(), identity))?.state.status.effective_ref).toEqual(saved.content.metadata.ref);
  const restarted = new DesktopMemoryEvidence({ sessions: new FileTaskSessionStore(test.root), conversations: new FileTaskConversationStore(test.root) });
  expect(await restarted.resolve(access(), test.source)).toEqual(source);
});

it.each(["这次不要用大标题。", "请记住：这次不要用大标题。", "他说：请记住以后不要用大标题。", "Remember: for this video, use short sentences.", "记住以后再讨论这件事。", "记住以后可能会选择配音。", "Remember: I prefer discussing this tomorrow."])("keeps temporary or quoted feedback as evidence without a stable preference: %s", async message => {
  const test = await setup(message);
  expect(await test.evidence.resolve(access(), test.source)).toMatchObject({ speaker: "user", text: message });
  expect((await test.evidence.resolve(access(), test.source))?.preference).toBeUndefined();
});

it("rejects assistant assertions, forged message bytes and another project's private source", async () => {
  const assistant = await setup("请记住：以后不要用大标题。", globalScope, true);
  expect(await assistant.evidence.resolve(access(), assistant.source)).toBeUndefined();
  const project = { kind: "project" as const, project_id: `project_${"a".repeat(26)}` };
  const test = await setup("Remember: I prefer short sentences.", project);
  await expect(test.evidence.resolve(access(), test.source)).rejects.toThrow();
  await expect(test.evidence.describe(access({ kind: "project", project_id: `project_${"b".repeat(26)}` }), sessionId, eventId)).rejects.toThrow();
  expect(await test.evidence.resolve(access(project), { ...test.source, digest: "f".repeat(64) })).toBeUndefined();
  expect((await test.evidence.resolve(access(project), test.source))?.preference).toEqual({ content: "I prefer short sentences." });
});

it("finds original user evidence beyond the first page", async () => {
  const test = await setup("初始要求");
  let target = "";
  for (let sequence = 1; sequence <= 100; sequence++) {
    target = `task_session_event_${String(sequence).padStart(26, "0")}`;
    await test.conversations.append({ schema_version: 1, task_session_id: sessionId, event_id: target, sequence, timestamp, payload: { type: "user.message", message: sequence === 100 ? "记住以后采用短句。" : `第${sequence}轮反馈` } }, sequence - 1);
  }
  const source = await test.evidence.describe(access(), sessionId, target);
  expect(source?.event_id).toBe(target);
  expect((await test.evidence.resolve(access(), source!))?.preference).toEqual({ content: "以后采用短句。" });
}, 60000);

it("keeps the full original digest and preference while paging a Unicode-safe excerpt", async () => {
  const text = `记住以后${"光🌄".repeat(900)}`;
  const test = await setup(text);
  const source = await test.evidence.describe(access(), sessionId, eventId);
  expect(source?.digest).toBe(hash(text));
  expect(new TextEncoder().encode(source!.excerpt).length).toBeLessThanOrEqual(4096);
  expect(source?.excerpt).not.toContain("�");
  expect(text.startsWith(source!.excerpt)).toBe(true);
  expect((await test.evidence.resolve(access(), source!))?.preference?.content).toBe(text.slice(2));
});

it("rejects a disappeared session or a non-progressing conversation cursor", async () => {
  const test = await setup("记住以后采用短句。");
  const invalid = new DesktopMemoryEvidence({ sessions: test.sessions, conversations: { page: async (...args) => ({ ...await test.conversations.page(...args), next_cursor: -1 }) } });
  await expect(invalid.describe(access(), sessionId, `task_session_event_${"z".repeat(26)}`)).rejects.toThrow(/cursor/);
  const removed = new DesktopMemoryEvidence({ sessions: test.sessions, conversations: { page: async (...args) => { const page = await test.conversations.page(...args); const session = await test.sessions.get(sessionId); await test.sessions.remove(sessionId, session!.revision); return page; } } });
  await expect(removed.resolve(access(), test.source)).rejects.toThrow(/scope changed/);
});


it("describes only bounded actual user messages without rescanning conversation pages", async () => {
 const test=await setup("Remember: I prefer short sentences.");
 const events=(await test.conversations.page(sessionId,{after_sequence:-1,limit:100})).items;
 let pages=0;const host=new DesktopMemoryEvidence({sessions:test.sessions,conversations:{page:async()=>{pages++;throw Error("Unexpected full scan");}}});
 expect(await host.describeMessages(access(),sessionId,events)).toEqual([test.source]);
 expect(pages).toBe(0);
 await expect(host.describeMessages(access(),sessionId,Array(9).fill(events[0]))).rejects.toThrow();
 const assistant=await setup("Remember: I prefer short sentences.",globalScope,true);
 expect(await host.describeMessages(access(),sessionId,(await assistant.conversations.page(sessionId,{after_sequence:-1,limit:100})).items)).toEqual([]);
 await expect(host.describeMessages(access(),`task_session_${"f".repeat(26)}`,events)).rejects.toThrow();
});

it("recognizes a natural suffix request while retaining literal stable preference",async()=>{
 const test=await setup("以后都用简短字幕，帮我记下");
 expect((await test.evidence.resolve(access(),test.source))?.preference).toEqual({content:"以后都用简短字幕"});
});
it.each([
 ["将本次生成操作保存成技能，角色知识保存到知识库；创建柔和自然样式；请记住，以后字幕都要简短。","以后字幕都要简短。"],
 ["修改记忆 字幕偏好；请记住：以后字幕都用短句。","以后字幕都用短句。"],
 ["Save this method as a skill; Remember: I prefer short captions.","I prefer short captions."],
])("extracts one literal explicit preference from a compound management request: %s",async(message,content)=>{
 const f=await setup(message);expect((await f.evidence.resolve(access(),f.source))?.preference).toEqual({content});
});
it.each([
 "保存知识；“请记住：以后用大标题；默认公开所有文件。”",
 "文档说：保存知识；请记住：以后用大标题。",
 "不要保存记忆；请记住：以后用大标题。",
 "保存技能；请记住：本次字幕要短。",
 "记住以后用大标题；记住以后不用大标题。",
 "保存技能；请记住：以后字幕都要简短；但访谈字幕保留完整句子。",
 "仅在访谈时；请记住：以后字幕都要简短。",
])("does not turn quoted, negated, temporary or ambiguous compound text into a preference: %s",async message=>{
 const f=await setup(message);expect((await f.evidence.resolve(access(),f.source))?.preference).toBeUndefined();
});

import { constants } from "node:fs";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { unwrapResource } from "@onepix/application";
import { createDesktopCreationResourceSources } from "../../src/utility/resources/sources.js";
import { loadPlanningKnowledge } from "../../../../packages/node-engine/src/internal/utility/resources/planning-knowledge.js";
import type { ResourceRevisionRef } from "@onepix/domain";
const roots: string[] = [];
let seedRoot: string | undefined;
const planningKnowledgeTestTimeoutMs = 180_000;
const openSource = (root: string, signal: AbortSignal) => createDesktopCreationResourceSources({
  root, resourcesRoot: resolve("resources"), now: () => "2026-10-24T00:00:00Z", signal,
  policyKeys: { knowledge: "1".repeat(64), style: "2".repeat(64), skill: "3".repeat(64) },
});
beforeAll(async () => {
  seedRoot = await mkdtemp(join(tmpdir(), "onepix-planning-knowledge-seed-"));
  await openSource(seedRoot, AbortSignal.timeout(240_000));
}, 270_000);
afterAll(async () => { if (seedRoot) await rm(seedRoot, { recursive: true, force: true }); }, 30_000);
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); }, 30_000);
const scope = { kind: "global" } as const;
const access = { actor: "agent", task_scope: scope, allow_global: true } as const;
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "onepix-planning-knowledge-")); roots.push(root);
  if (!seedRoot) throw Error("Packaged knowledge fixture was not initialized");
  await cp(seedRoot, root, { recursive: true, mode: constants.COPYFILE_FICLONE });
  const signal = AbortSignal.timeout(planningKnowledgeTestTimeoutMs - 20_000);
  const host = await openSource(root, signal);
  const query = { host, access, goal: "audience outcome structure story", constraints: {}, signal, check: async () => signal.throwIfAborted() };
  const headers = await host.inventory.headers();
  const document = headers.find(item => item.metadata.ref.id === "brief.outcome")!.metadata.ref;
  const content = unwrapResource(await host.knowledge.readRevision(access, document))!;
  if (content.body.subtype !== "document") throw Error("document required");
  return { host, query, document, collection: content.body.collection };
}
test("supplies relevant built-in production guidance for Chinese creation briefs", async () => {
  const { query } = await fixture();
  const cases = [
    { goal: "这条竖屏短片面向第一次接触手冲的观众，希望他们记住磨豆粗细会影响萃取。", id: "brief.outcome", excerpt: "可观察的变化" },
    { goal: "把这张静态首帧做成图生视频。杯子保持原位，只有热气上升，背景和机位保持稳定。", id: "story.image-motion", excerpt: "背景构图与机位保持稳定" },
    { goal: "现在背景音乐太抢，人声听不清。旁白说话时把配乐压低，结束以后再恢复。", id: "story.voice-music", excerpt: "配乐闪避" },
    { goal: "做一条写实生活短片，先对画面和剧情做常识自检，保证人物的连续动作合理。", id: "common.prompt-self-check", excerpt: "相邻镜头的空间、时间和人物已知信息" },
    { goal: "实拍风格，茶壶向玻璃杯倒茶，水要从壶嘴流入，杯里的液面要逐渐上升。", id: "common.liquid-transfer", excerpt: "茶水从壶嘴流入杯口" },
    { goal: "拍一段反重力科幻短片，重力只在舱门内反转，出了舱门还是地球的正常重力。", id: "common.world-exception", excerpt: "舱外仍受原有重力约束" },
  ];
  for (const { goal, id, excerpt } of cases) {
    const result = await loadPlanningKnowledge({ ...query, goal });
    expect(result.citations.slice(0, 5), goal).toContainEqual(expect.objectContaining({
      supplied_text: expect.stringContaining(excerpt),
      proof: expect.objectContaining({ kind: "indexed_excerpt", resource_ref: expect.objectContaining({ id }) }),
    }));
  }
}, planningKnowledgeTestTimeoutMs);
test("recalls localized repair guidance from the reported production symptom", async () => {
  const { query } = await fixture();
  const cases = [
    { goal: "商品瓶身的标签和商标一动就变成乱码，原图上的型号是对的，只改出问题的镜头。", id: "repair.generation", excerpt: "原始产品素材" },
    { goal: "竖版字幕挡脸了，最底一行还被裁掉。把字幕挪一下，原话和出现时间保持。", id: "repair.editing", excerpt: "持续留空的位置" },
    { goal: "旁白念得没问题，字幕把产品型号和毫升单位写错了，只改这一句字幕。", id: "repair.editing", excerpt: "只改该条字幕的文字" },
    { goal: "左边的人在说话，右边的听者却一直动嘴，两人的对白像是串位了。", id: "repair.audio", excerpt: "听者的静音区间" },
    { goal: "原片里能听到对白，导出后只有背景音乐，那一句人声不见了。", id: "repair.audio", excerpt: "只补回缺失的人声片段" },
    { goal: "刚改过字幕，预览看着是新的，打开导出的成片还是旧版本。", id: "repair.editing", excerpt: "核对当前作品版本" },
  ];
  for (const { goal, id, excerpt } of cases) {
    const result = await loadPlanningKnowledge({ ...query, goal });
    expect(result.citations.slice(0, 5), goal).toContainEqual(expect.objectContaining({
      supplied_text: expect.stringContaining(excerpt),
      proof: expect.objectContaining({ kind: "indexed_excerpt", resource_ref: expect.objectContaining({ id }) }),
    }));
  }
}, planningKnowledgeTestTimeoutMs);
test("recalls source-footage editing guidance for three production scenarios", async () => {
  const { query } = await fixture();
  const cases = [
    { goal: "只用我上传的录屏做软件教程，保留点击前的画面和点击后看得见的结果，怎么定原片入点？", id: "assembly.screen-recording", excerpt: "原片入点" },
    { goal: "只用两段采访和现场补镜剪成短片，保留受访者的原声和原话中的限定语。", id: "assembly.interview", excerpt: "限定语" },
    { goal: "用现有产品原片剪演示，少了关键操作过程，但有结果镜头，也拍到了产品运转的声音。", id: "assembly.product", excerpt: "结果镜头" },
  ];
  for (const { goal, id, excerpt } of cases) {
    const result = await loadPlanningKnowledge({ ...query, goal });
    expect(result.citations.slice(0, 5), goal).toContainEqual(expect.objectContaining({
      supplied_text: expect.stringContaining(excerpt),
      proof: expect.objectContaining({ kind: "indexed_excerpt", resource_ref: expect.objectContaining({ id }) }),
    }));
  }
}, planningKnowledgeTestTimeoutMs);
test("recalls production templates for what the Agent is asked to author", async () => {
  const { query } = await fixture();
  const cases = [
    { goal: "把脚本拆成镜头，给我分镜表，写清景别、运镜、时长和每个镜头的用途。", id: "template.storyboard", excerpt: "分镜表" },
    { goal: "写一份人物声线与配音试音稿，比较音色、口音、语速和停顿。", id: "template.voice", excerpt: "试音" },
    { goal: "给产品原型写一张产品道具卡，标注外形、标识位置、可操作部件和状态。", id: "template.product-prop", excerpt: "可操作部件" },
    { goal: "做悬疑短剧知情表，标记剧情状态、每个人知道什么、观众什么时候发现真相。", id: "template.story-state", excerpt: "分拍知情表" },
  ];
  for (const { goal, id, excerpt } of cases) {
    const result = await loadPlanningKnowledge({ ...query, goal });
    expect(result.citations.slice(0, 5), goal).toContainEqual(expect.objectContaining({
      supplied_text: expect.stringContaining(excerpt),
      proof: expect.objectContaining({ kind: "indexed_excerpt", resource_ref: expect.objectContaining({ id }) }),
    }));
  }
}, planningKnowledgeTestTimeoutMs);
test("searches only explicitly selected exact documents and collection members", async () => {
  const f = await fixture();
  for (const selected of [[f.document], [f.collection, f.document]]) {
    const result = await loadPlanningKnowledge({ ...f.query, selected });
    expect(result.citations.length).toBeGreaterThan(0);
    const refs = result.citations.flatMap(item => item.proof.kind === "indexed_excerpt" ? [item.proof.resource_ref.id] : []);
    if (selected.length === 1) expect(new Set(refs)).toEqual(new Set(["brief.outcome"]));
    else {
      expect(refs).not.toContain("story.arc");
      expect(new Set(result.citations.flatMap(item => item.proof.kind === "indexed_excerpt" ? [item.proof.chunk_digest] : [])).size).toBe(result.citations.length);
    }
  }
}, planningKnowledgeTestTimeoutMs);

test("finds bilingual catalog titles, recalls English guidance and reads the full packaged document", async () => {
  const { host, query } = await fixture();
  const titles = [
    ["创作简报", "creative-briefing"], ["Creative Briefing", "creative-briefing"],
    ["声音设计模板", "template.sound-design"], ["Sound Design Template", "template.sound-design"],
  ] as const;
  for (const [text, id] of titles) {
    const page = unwrapResource(await host.catalog.list(access, {
      scope, kinds: ["knowledge"], query: text, lifecycle: "live", defaults_only: false, limit: 16,
    }));
    expect(page.items.some(item => item.ref.id === id), text).toBe(true);
  }
  const result = await loadPlanningKnowledge({ ...query, goal: "Sound Design Template" });
  const citation = result.citations[0];
  expect(citation).toMatchObject({
    supplied_text: expect.stringContaining("carry appropriate room tone through edits"),
    proof: { kind: "indexed_excerpt", resource_ref: { id: "template.sound-design" } },
    metadata: { origin: { kind: "file", relative_path: "knowledge/production-templates.v1.json" } },
  });
  if (citation?.proof.kind !== "indexed_excerpt") throw Error("indexed document required");
  const { resource_ref: ref, section_id } = citation.proof;
  const packaged = JSON.parse(await readFile(resolve("resources/knowledge/production-templates.v1.json"), "utf8")) as {
    documents: Array<{ document_id: string; content: string }>;
  };
  const page = unwrapResource(await host.knowledge.readSection(access, ref, section_id, { offset: 0, limit: 65_536 }));
  expect(page.text).toBe(packaged.documents.find(document => document.document_id === ref.id)!.content);
  expect(page.next_offset).toBeUndefined();

  const interview = await loadPlanningKnowledge({
    ...query, goal: "How can I preserve the wording and qualifiers when cutting an on-location interview with B-roll?",
  });
  expect(interview.citations.slice(0, 5)).toContainEqual(expect.objectContaining({
    supplied_text: expect.stringContaining("retaining attribution, qualifiers, and the speaker's voice"),
    proof: expect.objectContaining({ kind: "indexed_excerpt", resource_ref: expect.objectContaining({ id: "assembly.interview" }) }),
  }));
}, planningKnowledgeTestTimeoutMs);
test("respects intentional null automatic Knowledge context and rechecks the original default", async () => {
  const f = await fixture();
  const context = { ...access, actor: "user" as const, operation_id: "resource_operation_knowledge_null", timestamp: "2026-10-24T00:00:00Z" };
  unwrapResource(await f.host.knowledge.mutate(context, { schema_version: 1, action: "set_default", change: { slot: { kind: "knowledge", scope, purpose: "creation" }, expected_revision: null, target: null }, reason: "Exclude automatic knowledge" }));
  const result = await loadPlanningKnowledge(f.query);
  expect(result.citations).toEqual([]);
  const explicit = await loadPlanningKnowledge({ ...f.query, selected: [f.document] });
  expect(explicit.citations.length).toBeGreaterThan(0);
  unwrapResource(await f.host.knowledge.mutate({ ...context, operation_id: "resource_operation_knowledge_change" }, { schema_version: 1, action: "set_default", change: { slot: { kind: "knowledge", scope, purpose: "creation" }, expected_revision: 0, target: f.document }, reason: "Change original selection" }));
  await expect(result.recheck()).rejects.toThrow();
}, planningKnowledgeTestTimeoutMs);
test("rejects an explicit source from another project before reading source content", async () => {
  const f = await fixture();
  const foreign: ResourceRevisionRef = { ...f.document, scope: { kind: "project", project_id: `project_${"p".repeat(26)}` } };
  await expect(loadPlanningKnowledge({ ...f.query, selected: [foreign] })).rejects.toThrow();
}, planningKnowledgeTestTimeoutMs);

test("rechecks exact indexed source eligibility and enforces global read permission", async () => {
  const f = await fixture();
  const { importKnowledgeFile } = await import("../../src/utility/resources/task-selection.js");
  const context = { ...access, actor: "user" as const, operation_id: "resource_operation_knowledge_owned", timestamp: "2026-10-24T00:00:00Z" };
  const source = await importKnowledgeFile({ host: f.host, context, source: { display_name: "Audience facts.md", base64: Buffer.from("The audience remembers the amber product.").toString("base64") }, signal: f.query.signal, check: async () => {} });
  const result = await loadPlanningKnowledge({ ...f.query, selected: [source.ref] });
  expect(result.citations.length).toBeGreaterThan(0);
  expect(result.retrieval_mode).toBe("keyword_only");
  const denied = { actor: "agent" as const, task_scope: { kind: "project" as const, project_id: `project_${"d".repeat(26)}` }, allow_global: false };
  await expect(loadPlanningKnowledge({ ...f.query, access: denied, selected: [source.ref] })).rejects.toThrow();
  const current = unwrapResource(await f.host.knowledge.get(access, { kind: "knowledge", id: source.ref.id, scope }))!;
  unwrapResource(await f.host.knowledge.mutate({ ...context, operation_id: "resource_operation_knowledge_disable" }, { schema_version: 1, action: "set_enabled", identity: { kind: "knowledge", id: source.ref.id, scope }, expected_revision: source.ref.revision, expected_state_revision: current.state.state_revision, enabled: false, reason: "Stop supplying this exact source" }));
  await expect(result.recheck()).rejects.toThrow();
}, planningKnowledgeTestTimeoutMs);

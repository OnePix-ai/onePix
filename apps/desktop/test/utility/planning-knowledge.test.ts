import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
import { unwrapResource } from "@onepix/application";
import { createDesktopCreationResourceSources } from "../../src/utility/resources/sources.js";
import { loadPlanningKnowledge } from "../../../../packages/node-engine/src/internal/utility/resources/planning-knowledge.js";
import type { ResourceRevisionRef } from "@onepix/domain";
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const scope = { kind: "global" } as const;
const access = { actor: "agent", task_scope: scope, allow_global: true } as const;
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "onepix-planning-knowledge-")); roots.push(root);
  const host = await createDesktopCreationResourceSources({ root, resourcesRoot: resolve("resources"), now: () => "2026-10-24T00:00:00Z", signal: new AbortController().signal, policyKeys: { knowledge: "1".repeat(64), style: "2".repeat(64), skill: "3".repeat(64) } });
  const query = { host, access, goal: "audience outcome structure story", constraints: {}, signal: new AbortController().signal, check: async () => {} };
  const headers = await host.inventory.headers();
  const document = headers.find(item => item.metadata.ref.id === "brief.outcome")!.metadata.ref;
  const content = unwrapResource(await host.knowledge.readRevision(access, document))!;
  if (content.body.subtype !== "document") throw Error("document required");
  return { host, query, document, collection: content.body.collection };
}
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
}, 90_000);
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
}, 90_000);
test("rejects an explicit source from another project before reading source content", async () => {
  const f = await fixture();
  const foreign: ResourceRevisionRef = { ...f.document, scope: { kind: "project", project_id: `project_${"p".repeat(26)}` } };
  await expect(loadPlanningKnowledge({ ...f.query, selected: [foreign] })).rejects.toThrow();
}, 90_000);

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
}, 90_000);

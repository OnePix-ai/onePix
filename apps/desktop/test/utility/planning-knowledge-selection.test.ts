import { createHash } from "node:crypto";
import { expect, test, vi } from "vitest";
import { knowledgeResourceBodySchema } from "@onepix/library-management";
import type { ResourceRevisionRef } from "@onepix/domain";
import { loadPlanningKnowledge } from "../../../../packages/node-engine/src/internal/utility/resources/planning-knowledge.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const scope = { kind: "global" } as const;
const access = { actor: "agent", task_scope: scope, allow_global: true } as const;
const now = "2026-10-24T00:00:00Z";
const ref = (id: string): ResourceRevisionRef => ({ kind: "knowledge", id, scope, revision: 0, digest: hash(id) });
const collection = ref("selected.collection");
const otherCollection = ref("other.collection");
const metadata = (id: string) => ({ schema_version: 1, ref: ref(id), name: id, summary: "Selection evidence", applicability: { stages: [] as string[], tags: [], languages: [], condition: "" }, origin: "user", dependencies: [], created_at: now, updated_at: now });
const status = (resource: ResourceRevisionRef) => ({ lifecycle: "live", requested_enabled: true, effective_ref: resource, validation: { state: "passed", ref: resource, issues: [] }, projection: { state: "ready", ref: resource, issues: [] } });
function document(id: string, parent = otherCollection) {
  const text = `needle evidence for ${id}`;
  const file = { schema_version: 1, id: `resource_file_${hash(id + "manifest")}`, owner: { kind: "knowledge", id, scope }, digest: hash(text), manifest_digest: hash(id + "manifest"), media_type: "text/plain", byte_length: Buffer.byteLength(text) };
  return { metadata: metadata(id), body: knowledgeResourceBodySchema.parse({ schema_version: 1, subtype: "document", collection: parent, source: { origin: { kind: "authored", description: "Selection evidence" }, snapshot: file, captured_at: now, attribution: "", usage: { state: "unknown" } }, interpretation: "source_material", evidence: { authority: { level: "unassessed", rationale: "" }, inference: null, assessments: [], human_reviews: [] }, sections: [{ id: "facts", title: "Facts", format: "text", content: file }] }), text };
}
function fixture(documents: ReturnType<typeof document>[]) {
  const roots = [collection, otherCollection].map(resource => ({ metadata: metadata(resource.id), body: knowledgeResourceBodySchema.parse({ schema_version: 1, subtype: "collection", description: "Selected sources" }), text: "" }));
  const records = [...documents, ...roots];
  const byId = new Map(records.map(item => [item.metadata.ref.id, item]));
  const ok = (value: unknown) => ({ status: "ok", value });
  const discover = vi.fn(async (request: { cursor?: { offset: number }; limit: number }) => {
    const offset = request.cursor?.offset ?? 0;
    const end = Math.min(offset + request.limit, records.length);
    const binding = { schema_version: 1, scope, query_digest: hash("query"), system_inventory_digest: hash("inventory"), catalog_revision: 0 };
    return ok({ ...binding, offset, total_count: records.length, items: records.slice(offset, end).map(record => ({ ...record.metadata, state_revision: 0, status: status(record.metadata.ref), default_bindings: [], system_protected: false, allowed_operations: ["read", "history", "preview", "clone", "update", "trash", "restore", "validate", "set_enabled", "set_default", "rebuild_projection"], restrictions: [] })), ...(end < records.length ? { next_cursor: { ...binding, offset: end } } : {}) });
  });
  const search = vi.fn(async (_access: unknown, resource: ResourceRevisionRef) => {
    const record = byId.get(resource.id)!;
    if (record.body.subtype !== "document") throw Error("document required");
    return ok({ indexed: true, ref: resource, offset: 0, total_count: 1, items: [{ text: record.text, score: 1, citation: { resource_ref: resource, source_digest: record.body.source.snapshot.digest, section_id: "facts", chunk_id: "chunk-0", chunk_digest: hash(record.text) } }] });
  });
  const operations = [
    { id: "resources.resolve", execute: async (request: { ref: ResourceRevisionRef }) => ok({ ref: request.ref, from: { kind: "exact" } }) },
    { id: "resources.list", execute: discover },
    ...["resources.read", "resources.knowledge.read-section", "resources.skill.read-file"].map(id => ({ id, execute: async () => { throw Error("not used by indexed planning retrieval"); } })),
  ].map(operation => ({ ...operation, effect: "read" }));
  // Exact reader contracts and citation schemas remain real; only finite owner/catalog I/O is doubled.
  const host = { toolkit: { operations }, bytesDigest: { digest: async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex") }, catalog: { getDefault: async () => ok(undefined) }, repositories: {}, knowledge: { readRevision: async (_access: unknown, resource: ResourceRevisionRef) => ok(byId.get(resource.id)), search } } as unknown as Parameters<typeof loadPlanningKnowledge>[0]["host"];
  const query = { host, access, goal: "needle", constraints: {}, signal: new AbortController().signal, check: async () => {} };
  return { query, discover, search };
}
test("queries an exact selection beyond item 256 without unrelated catalog discovery", async () => {
  const docs = Array.from({ length: 257 }, (_, index) => document(`source.${index}`));
  const f = fixture(docs);
  const result = await loadPlanningKnowledge({ ...f.query, selected: [docs[256]!.metadata.ref] });
  expect(result.citations).toHaveLength(1);
  expect(f.search.mock.calls.map(call => call[1].id)).toEqual(["source.256"]);
  expect(f.discover).not.toHaveBeenCalled();
  expect(result.report).toMatchObject({ direct_documents: 1, documents: { queried: 1 }, catalog: { pages: 0, scanned: 0, total: 0, complete: true } });
});
test("finds late collection members independently of the automatic discovery cap and queries mixed selections once", async () => {
  const direct = document("direct");
  const late = document("late.member", collection);
  const f = fixture([direct, ...Array.from({ length: 256 }, (_, index) => document(`unrelated.${index}`)), late]);
  const result = await loadPlanningKnowledge({ ...f.query, selected: [collection, direct.metadata.ref] });
  expect(new Set(result.citations.map(item => item.supplied_text))).toEqual(new Set([direct.text, late.text]));
  expect(f.search.mock.calls.map(call => call[1].id)).toEqual(["direct", "late.member"]);
  expect(result.report.catalog.pages).toBeGreaterThan(16);
  expect(result.report.catalog.complete).toBe(true);
  expect(result.report).toMatchObject({ direct_documents: 1, documents: { queried: 2 } });
});

test("automatic discovery stays bounded to 16 pages despite a larger report contract", async () => {
  const docs = Array.from({ length: 300 }, (_, index) => document(`automatic.${index}`));
  for (const doc of docs) doc.metadata.applicability.stages.push("script");
  const f = fixture(docs);
  const result = await loadPlanningKnowledge(f.query);
  expect(f.search).not.toHaveBeenCalled();
  expect(f.discover).toHaveBeenCalledTimes(16);
  expect(result.report.catalog).toMatchObject({ pages: 16, scanned: 256, total: 302, complete: false, next_cursor: { offset: 256 } });
  expect(result.report.remaining_hits_lower_bound).toBe(true);
});
test("explicit collection traversal keeps the 128 document query cap and an exact resume cursor", async () => {
  const direct = document("late.direct");
  const f = fixture([...Array.from({ length: 200 }, (_, index) => document(`member.${index}`, collection)), direct]);
  const result = await loadPlanningKnowledge({ ...f.query, selected: [collection, direct.metadata.ref] });
  expect(f.search).toHaveBeenCalledTimes(128);
  expect(f.search.mock.calls[0]![1]).toEqual(direct.metadata.ref);
  expect(result.citations.length).toBeLessThanOrEqual(16);
  expect(result.report).toMatchObject({ direct_documents: 1, documents: { queried: 128 }, catalog: { scanned: 127, total: 203, complete: false, next_cursor: { offset: 127 } }, remaining_hits_lower_bound: true });
});

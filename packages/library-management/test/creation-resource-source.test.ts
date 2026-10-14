import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { canonicalCreationValue, unwrapResource, type ResourceAccessContext, type ResourceResult, type ResourceOwnedCurrent } from "@onepix/application";
import { styleProfileBodySchema, type ResourceIdentity, type ResourceScope } from "@onepix/domain";
import { FileResourceAttachmentStore, FileResourceCatalog, FileResourceIntentAdmissionStore, FileResourceOwnerRepository, FileKnowledgeProjectionStore } from "@onepix/persistence";
import { ToolRegistry } from "@onepix/tools";
import { StyleFontLoader } from "../../resources/src/node/style-font-loader.js";
import { StyleSourceValidator } from "../../resources/src/node/style-source-validator.js";
import * as library from "../src/index.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const globalScope = { kind: "global" } as const;
const projectScope = { kind: "project", project_id: `project_${"p".repeat(26)}` } as const;
const access: ResourceAccessContext = { actor: "user", task_scope: globalScope, allow_global: true };
const timestamp = "2026-09-10T00:00:00Z";
const bytesDigest = { digest: async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex") };
const fields = { name: "创作资料", summary: "来源", applicability: { stages: [], tags: [], languages: [], condition: "" } };
const memory = (content = "短句🙂，保留事实。") => ({ schema_version: 1, preference_key: "concise", content, basis: "explicit", evidence: [{ kind: "user_edit" }], merged_sources: [] });
const skill = (files: unknown[]) => ({ schema_version: 1, manifest: { schema_version: 2, id: "skill.custom", version: "1.0.0", description: "Keep facts", capabilities: ["script.edit"], dependencies: { commands: [], skills: [] }, permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] }, execution: { worker_role: "editor", max_turns: 2, max_retries: 0, completion_artifact_kinds: ["script"] } }, markdown: "---\nname: skill.custom\ndescription: Keep facts\n---\n保留事实。", files, resource_dependencies: [], examples: [{ id: "facts", input: "缩短", criteria: [{ id: "preserve", instruction: "保留事实" }] }] });
function value<T>(result: ResourceResult<T>): T { expect(result.status, JSON.stringify(result)).toBe("ok"); return unwrapResource(result); }
async function savedFiles(root: string) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return Object.fromEntries(await Promise.all(entries.filter(entry => entry.isFile()).map(async entry => [join(entry.parentPath, entry.name), await bytesDigest.digest(await readFile(join(entry.parentPath, entry.name)))])));
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "onepix-source-reader-")); roots.push(root); let sequence = 0;
  const isSystemId = () => false;
  const files = new FileResourceAttachmentStore({ root, isSystemId });
  const common = <T>(kind: ResourceIdentity["kind"], body: z.ZodType<T>) => ({ repository: new FileResourceOwnerRepository({ root, kind, body, isSystemId }), admissions: new FileResourceIntentAdmissionStore({ root, kind, body, isSystemId }), digests: { digest: async (input: unknown) => bytesDigest.digest(new TextEncoder().encode(canonicalCreationValue(input))) }, isSystemId });
  const runtime = vi.fn(async () => ({ tools: new ToolRegistry(), commands: [], skills: [], capabilities: ["script.edit"], permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] } }));
  const validation = new StyleSourceValidator({ files, fonts: new StyleFontLoader({ packagedRoot: resolve("resources"), files }) });
  const memoryDependencies = common("memory", library.memoryResourceBodySchema);
  const owners = {
    memory: new library.MemoryResourceOwner({ ...memoryDependencies, publications: memoryDependencies.repository, evidence: { resolve: async () => undefined } }),
    knowledge: new library.KnowledgeResourceOwner({ ...common("knowledge", library.knowledgeResourceBodySchema), files, projections: new FileKnowledgeProjectionStore({ root, files }) }),
    skill: new library.SkillResourceOwner({ ...common("skill", library.skillResourceBodySchema), files, bytesDigest, runtime: { snapshot: runtime } }),
    style: new library.StyleResourceOwner({ ...common("style", styleProfileBodySchema), files, bytesDigest, validation }),
  };
  const catalog = new FileResourceCatalog({ root, system: async () => [], describe: library.describeResource });
  const toolkit = library.createResourceToolkit({ owners, catalog, files });
  const mutate = async (kind: ResourceIdentity["kind"], input: unknown, task_scope: ResourceScope = globalScope) => value(await owners[kind].mutate({ ...access, task_scope, operation_id: `resource_operation_source_${++sequence}`, timestamp }, input));
  const save = async (kind: ResourceIdentity["kind"], body: unknown, id = `${kind}.custom`, scope: ResourceScope = globalScope) => {
    const identity = { kind, id, scope }, current = value<ResourceOwnedCurrent<unknown> | undefined>(await owners[kind].get({ ...access, task_scope: scope }, identity));
    return (await mutate(kind, { schema_version: 1, action: current ? "update" : "create", identity, ...(current ? { expected_revision: current.state.ref.revision } : {}), fields, body, reason: "保存原始资料" }, scope)).receipt.resource_ref!;
  };
  const reader = (replacement = toolkit, digest = bytesDigest) => new library.CreationResourceSourceReader({ toolkit: replacement, bytesDigest: digest });
  return { root, owners, toolkit, files, catalog, runtime, mutate, save, reader };
}
const query = { scope: globalScope, kinds: [], query: "", lifecycle: "live", defaults_only: false, limit: 1 } as const;
it("reads the exact historical JSON body after a newer disabled head, separately from eligible selection", async () => {
  const f = await fixture(), ref = await f.save("memory", memory());
  const identity = { kind: ref.kind, id: ref.id, scope: ref.scope };
  const current = value(await f.owners.memory.get(access, identity))!;
  await f.mutate("memory", { schema_version: 1, action: "validate", identity, expected_revision: ref.revision, expected_state_revision: current.state.state_revision, reason: "验证真实偏好" });
  expect(value(await f.reader().select(access, { kind: "exact", ref }))).toEqual({ ref, from: { kind: "exact" } });
  const slot = { scope: globalScope, kind: "memory", purpose: "video" };
  const bound = await f.mutate("memory", { schema_version: 1, action: "set_default", change: { slot, expected_revision: null, target: ref }, reason: "选择默认" });
  expect(value(await f.reader().select(access, { kind: "default", resource_kind: "memory", purpose: "video" }))).toEqual({ ref, from: { kind: "default", binding: bound.receipt.default_bindings[0] } });
  expect(value(await f.reader().select(access, { kind: "default", resource_kind: "memory", purpose: "missing" }))).toBeNull();
  await f.save("memory", memory("新内容"));
  const head = value(await f.owners.memory.get(access, identity))!;
  await f.mutate("memory", { schema_version: 1, action: "set_enabled", identity, expected_revision: head.state.ref.revision, expected_state_revision: head.state.state_revision, enabled: false, reason: "禁用" });
  const before = await savedFiles(f.root);
  const page = value(await f.reader().read(access, { ref, source: { kind: "body" }, offset: 0, limit: 65_536 }));
  expect(page).toMatchObject({ schema_version: 1, ref, source: { kind: "body" }, format: "json", completeness: "whole", offset: 0 });
  expect(JSON.parse(page.text)).toEqual(memory());
  expect(page.page_digest).toBe(await bytesDigest.digest(new TextEncoder().encode(page.text)));
  expect(page.page_digest).not.toBe(ref.digest);
  expect(await f.reader().select(access, { kind: "exact", ref })).toMatchObject({ status: "error", error: { code: "revision_conflict" } });
  expect(await savedFiles(f.root)).toEqual(before); expect(f.runtime).not.toHaveBeenCalled();
});
it("preserves actual discovery cursors and isolates scoped same-ID reads", async () => {
  const f = await fixture(), ref = await f.save("memory", memory("全局")), local = await f.save("memory", memory("项目"), ref.id, projectScope);
  await f.save("memory", memory(), "other");
  const reader = f.reader(), first = value(await reader.discover(access, query));
  expect(first).toEqual(value(await f.catalog.list(access, { ...query, kinds: [] })));
  expect(first.next_cursor).toBeDefined();
  const continuation = { ...query, cursor: first.next_cursor };
  expect(value(await reader.discover(access, continuation))).toEqual(value(await f.catalog.list(access, { ...query, kinds: [], cursor: first.next_cursor! })));
  expect(await reader.read(access, { ref: local, source: { kind: "body" }, offset: 0, limit: 65_536 })).toMatchObject({ status: "error", error: { code: "scope_denied" } });
  const projectAccess = { ...access, task_scope: projectScope, allow_global: false };
  expect(JSON.parse(value(await reader.read(projectAccess, { ref: local, source: { kind: "body" }, offset: 0, limit: 65_536 })).text)).toEqual(memory("项目"));
  expect(await reader.read(projectAccess, { ref, source: { kind: "body" }, offset: 0, limit: 65_536 })).toMatchObject({ status: "error", error: { code: "scope_denied" } });
});
it("returns exact UTF-8 knowledge and Skill attachment pages without concatenation or effects", async () => {
  const f = await fixture(), collection = await f.save("knowledge", { schema_version: 1, subtype: "collection", description: "资料集合" }, "collection");
  const text = "\uFEFF" + "长文🙂。".repeat(8_000) + "结尾证据";
  const attachment = value(await f.files.put(access, { kind: "knowledge", id: "knowledge.custom", scope: globalScope }, { media_type: "text/plain", bytes: new TextEncoder().encode(text) }));
  const ref = await f.save("knowledge", { schema_version: 1, subtype: "document", collection, source: { origin: { kind: "authored", description: "真实原文" }, snapshot: attachment, captured_at: timestamp, attribution: "test", usage: { state: "unknown" } }, interpretation: "source_material", evidence: { authority: { level: "unassessed", rationale: "" }, inference: null, assessments: [], human_reviews: [] }, sections: [{ id: "full", title: "全文", format: "text", content: attachment }] });
  const skillFile = value(await f.files.put(access, { kind: "skill", id: "skill.custom", scope: globalScope }, { media_type: "text/markdown", bytes: new TextEncoder().encode(text) }));
  const skillRef = await f.save("skill", skill([{ path: "references/full.md", encoding: "utf8", ref: skillFile }]));
  const before = await savedFiles(f.root), reader = f.reader();
  for (const item of [{ ref, source: { kind: "knowledge_section", section_id: "full" }, attachment }, { ref: skillRef, source: { kind: "skill_file", path: "references/full.md" }, attachment: skillFile }]) {
    const first = value(await reader.read(access, { ref: item.ref, source: item.source, offset: 0, limit: 65_536 }));
    const second = value(await reader.read(access, { ref: item.ref, source: item.source, offset: first.next_offset, limit: 65_536 }));
    expect(first.text + second.text).toBe(text);
    for (const page of [first, second]) {
      expect(page).toMatchObject({ source: item.source, ref: item.ref, format: "text", completeness: "partial" });
      expect(page.attachment_ref).toEqual(item.source.kind === "skill_file" ? item.attachment : undefined);
      expect(page.page_digest).toBe(await bytesDigest.digest(new TextEncoder().encode(page.text)));
    }
    expect(second.next_offset).toBeUndefined();
    const tiny = value(await reader.read(access, { ref: item.ref, source: item.source, offset: 0, limit: 7 }));
    expect(tiny.text).toBe("\uFEFF长"); expect(tiny.next_offset).toBe(6);
    expect(await reader.read(access, { ref: item.ref, source: item.source, offset: 1, limit: 7 })).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  }
  const markdown = value(await reader.read(access, { ref: skillRef, source: { kind: "skill_file", path: "SKILL.md" }, offset: 0, limit: 65_536 }));
  expect(markdown.text).toBe(skill([]).markdown); expect(markdown.completeness).toBe("whole"); expect(markdown.attachment_ref).toBeUndefined();
  expect(await reader.read(access, { ref: skillRef, source: { kind: "skill_file", path: "references/missing.md" }, offset: 0, limit: 64 })).toMatchObject({ status: "error", error: { code: "not_found" } });
  expect(await reader.read(access, { ref, source: { kind: "knowledge_section", section_id: "missing" }, offset: 0, limit: 64 })).toMatchObject({ status: "error", error: { code: "not_found" } });
  expect(await savedFiles(f.root)).toEqual(before); expect(f.runtime).not.toHaveBeenCalled();
});
it("snapshots input and trusted access before awaits and detaches actual source outputs", async () => {
  const f = await fixture(), ref = await f.save("memory", memory());
  const original = structuredClone(ref), context = { ...access }, request = { ref, source: { kind: "body" }, offset: 0, limit: 65_536 };
  let actual: unknown;
  const toolkit = { operations: f.toolkit.operations.map(operation => operation.id === "resources.read" ? { ...operation, execute: async (...args: Parameters<typeof operation.execute>) => { await Promise.resolve(); actual = await operation.execute(...args); return actual; } } : operation) };
  const pending = f.reader(toolkit).read(context, request);
  context.allow_global = false; request.ref.digest = "f".repeat(64); request.offset = 1;
  const page = value(await pending);
  expect(page.ref).toEqual(original);
  const raw = actual as { value: { ref: { digest: string }; text: string } };
  raw.value.ref.digest = "e".repeat(64); raw.value.text = "changed";
  expect(page.ref).toEqual(original); expect(JSON.parse(page.text)).toEqual(memory());
});
it("rejects bounded malformed requests and unsupported selectors before any tool call", async () => {
  const f = await fixture(), ref = await f.save("memory", memory());
  const calls = vi.fn();
  const toolkit = { operations: f.toolkit.operations.map(operation => ({ ...operation, execute: async (...args: Parameters<typeof operation.execute>) => { calls(...args); return operation.execute(...args); } })) };
  const reader = f.reader(toolkit), request = { ref, source: { kind: "body" }, offset: 0, limit: 64 };
  for (const bad of [{ ...request, source: { kind: "unknown" } }, { ...request, source: { kind: "knowledge_section", section_id: "full" } }, { ...request, source: { kind: "skill_file", path: "SKILL.md" } }, { ...request, grants: [] }, { ...request, ref: { ...ref, digest: "bad" } }, ...[-1, 1.5, Number.MAX_SAFE_INTEGER + 1].map(offset => ({ ...request, offset })), ...[0, 3, 65_537, Infinity].map(limit => ({ ...request, limit }))]) expect(await reader.read(access, bad)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  expect(await reader.discover(access, { ...query, limit: 65 })).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  expect(await reader.select(access, { kind: "exact", ref, adopted: true })).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  expect(calls).not.toHaveBeenCalled();
  value(await reader.read(access, request));
  expect(calls).toHaveBeenCalledTimes(1);
  expect(calls.mock.calls[0]![1]).toEqual({ access });
  const operation = f.toolkit.operations.find(operation => operation.id === "resources.read")!;
  for (const operations of [f.toolkit.operations.filter(item => item !== operation), [...f.toolkit.operations, operation], f.toolkit.operations.map(item => item === operation ? { ...item, effect: "mutation" as const } : item)]) expect(() => f.reader({ operations })).toThrow(/exactly one read operation/u);
});
it("validates actual outputs independently of claimed toolkit codecs and rejects forged proofs", async () => {
  const f = await fixture(), ref = await f.save("memory", memory());
  const request = { ref, source: { kind: "body" }, offset: 0, limit: 64 };
  const operation = f.toolkit.operations.find(operation => operation.id === "resources.read")!;
  const real = await operation.execute({ ref, offset: 0, limit: 64 }, { access });
  const forge = (alter: (value: Record<string, unknown>) => void) => {
    const actual = structuredClone(real) as { value: Record<string, unknown> }; alter(actual.value);
    return f.reader({ operations: f.toolkit.operations.map(item => item === operation ? { ...item, outputSchema: z.unknown(), execute: async () => actual } : item) });
  };
  const alterations = [
    (page: Record<string, unknown>) => { page.ref = { ...ref, digest: "f".repeat(64) }; },
    (page: Record<string, unknown>) => { page.offset = 1; page.next_offset = 65; },
    (page: Record<string, unknown>) => { page.text = "x".repeat(65); page.next_offset = 65; },
    (page: Record<string, unknown>) => { page.next_offset = 0; },
    (page: Record<string, unknown>) => { page.total_bytes = 1; },
    (page: Record<string, unknown>) => { page.adopted = true; },
    (page: Record<string, unknown>) => { (page.metadata as { ref: unknown }).ref = { ...ref, revision: 99 }; },
    (page: Record<string, unknown>) => { (page.recorded_state as { ref: unknown }).ref = { ...ref, revision: 99 }; },
  ];
  for (const alter of alterations) expect(await forge(alter).read(access, request)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  expect(await f.reader(f.toolkit, { digest: async () => "sha256:invalid" }).read(access, request)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  const textOperation = f.toolkit.operations.find(item => item.id === "resources.skill.read-file")!;
  const skillRef = { ...ref, kind: "skill" as const }, textRequest = { ref: skillRef, source: { kind: "skill_file", path: "SKILL.md" }, offset: 0, limit: 4 };
  for (const page of [{ ref, text: "test", offset: 0, total_bytes: 4 }, { ref: skillRef, text: "test", offset: 1, total_bytes: 5 }, { ref: skillRef, text: "longer", offset: 0, total_bytes: 6 }]) {
    const reader = f.reader({ operations: f.toolkit.operations.map(item => item === textOperation ? { ...item, outputSchema: z.unknown(), execute: async () => ({ status: "ok", value: page }) } : item) });
    expect(await reader.read(access, textRequest)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  }
  const proof = value(await f.reader().read(access, request));
  for (const bad of [{ ...proof, completeness: "whole" }, { ...proof, page_digest: "bad" }, { ...proof, format: "text" }, { ...proof, source: { kind: "skill_file", path: "../secret" } }]) expect(library.creationResourceSourcePageSchema.safeParse(bad).success).toBe(false);
  for (const id of ["resources.list", "resources.resolve"]) {
    const reader = f.reader({ operations: f.toolkit.operations.map(item => item.id === id ? { ...item, outputSchema: z.unknown(), execute: async () => ({ status: "ok", value: { unexpected: true } }) } : item) });
    expect(await (id === "resources.list" ? reader.discover(access, query) : reader.select(access, { kind: "exact", ref }))).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  }
});

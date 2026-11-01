import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { z } from "zod";
import { AgentCommandRegistry, type AgentCommandRunContext } from "@onepix/agent-execution";
import { unwrapResource, type ResourceAccessContext } from "@onepix/application";
import { resourceOperationSchema, styleProfileBodySchema, type ResourceIdentity, type ResourceRevisionRef } from "@onepix/domain";
import { KnowledgeResourceOwner, MemoryResourceOwner, SkillResourceOwner, StyleResourceOwner, createResourceToolkit, knowledgeResourceBodySchema, memoryResourceBodySchema, skillResourceBodySchema } from "@onepix/library-management";
import { FileResourceAttachmentStore, FileResourceCatalog, FileResourceIntentAdmissionStore, FileResourceOwnerRepository, FileKnowledgeProjectionStore } from "@onepix/persistence";
import { ToolRegistry } from "@onepix/tools";
import { canonicalAgentJson, recordFileName } from "../../../../packages/persistence/src/agent-record-file.js";
import { StyleFontLoader } from "../../../../packages/resources/src/node/style-font-loader.js";
import { StyleSourceValidator } from "../../../../packages/resources/src/node/style-source-validator.js";
import { source } from "../../../../packages/resources/test/style-profile-fixture.js";
import { createResourceAgentCommands } from "../../src/utility/agent/resource-commands.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const scope = { kind: "global" } as const;
const access: ResourceAccessContext = { actor: "agent", task_scope: scope, allow_global: true, allow_global_write: true };
const timestamp = "2026-09-08T00:00:00Z";
const fields = { name: "创作资源", summary: "可读取及维护", applicability: { stages: [], tags: [], languages: ["zh"], condition: "" } };
const hash = (value: unknown) => createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
const identity = (kind: ResourceIdentity["kind"], id = `${kind}.custom`): ResourceIdentity => ({ kind, id, scope });
const createIntent = (kind: ResourceIdentity["kind"], body: unknown, id?: string) => ({ schema_version: 1, action: "create", identity: identity(kind, id), fields, body, reason: "保存可复用的创作资源" });
const memory = { schema_version: 1, preference_key: "narration.concise", content: "短句，留白。", basis: "inferred", evidence: [{ kind: "inference", rationale: "从当前草稿提炼，等待明确依据" }], merged_sources: [] };
const skill = (files: unknown[] = []) => ({ schema_version: 1, manifest: { schema_version: 2, id: "skill.custom", version: "1.0.0", description: "Keep facts in concise sentences", capabilities: ["script.edit"], dependencies: { commands: [], skills: [] }, permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] }, execution: { worker_role: "editor", max_turns: 2, max_retries: 0, completion_artifact_kinds: ["script"] } }, markdown: "---\nname: skill.custom\ndescription: Keep facts in concise sentences\n---\n保留事实，用短句表达。", files, resource_dependencies: [], examples: [{ id: "facts", input: "缩短一句话", criteria: [{ id: "preserve", instruction: "原事实保持完整" }] }] });

async function setup(options: { scope?: ResourceAccessContext["task_scope"]; allowGlobal?: boolean; loseReply?: boolean; interruptCommit?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "onepix-resource-toolkit-")); roots.push(root);
  const isSystemId = (_kind: ResourceIdentity["kind"], id: string) => id.endsWith(".builtin");
  let loseReply = options.loseReply ?? false;
  const files = new FileResourceAttachmentStore({ root, isSystemId });
  const common = <T>(kind: ResourceIdentity["kind"], body: z.ZodType<T>) => ({
    repository: new FileResourceOwnerRepository({ root, kind, body, isSystemId, hooks: { beforeAppend: async () => { if (options.interruptCommit) throw new Error("before commit interrupted"); }, afterAppend: async () => { if (loseReply) { loseReply = false; throw new Error("ack lost"); } } } }),
    admissions: new FileResourceIntentAdmissionStore({ root, kind, body, isSystemId }),
    digests: { digest: async (value: unknown) => hash(value) }, isSystemId,
  });
  const bytesDigest = { digest: async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex") };
  const open = (now = timestamp) => {
    const owners = {
      memory: new MemoryResourceOwner({ ...common("memory", memoryResourceBodySchema), evidence: { resolve: async () => undefined } }),
      knowledge: new KnowledgeResourceOwner({ ...common("knowledge", knowledgeResourceBodySchema), files, projections: new FileKnowledgeProjectionStore({ root, files }) }),
      skill: new SkillResourceOwner({ ...common("skill", skillResourceBodySchema), files, bytesDigest, runtime: { snapshot: async () => ({ tools: new ToolRegistry(), commands: [], skills: [], capabilities: ["script.edit"], permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] } }) } }),
      style: new StyleResourceOwner({ ...common("style", styleProfileBodySchema), files, bytesDigest, validation: new StyleSourceValidator({ files, fonts: new StyleFontLoader({ packagedRoot: resolve("resources"), files }) }) }),
    };
    const catalog = new FileResourceCatalog({ root, describe: value => ({ ...value.metadata, state_revision: value.state.state_revision, status: value.state.status, default_bindings: [...value.defaults], system_protected: false, allowed_operations: [...resourceOperationSchema.options], restrictions: [] }) });
    const toolkit = createResourceToolkit({ owners, catalog, files });
    const commands = createResourceAgentCommands({ toolkit, access: async () => ({ task_scope: options.scope ?? scope, allow_global: options.allowGlobal ?? true, allow_global_write: true }), now: () => now });
    const registry = new AgentCommandRegistry(commands);
    const refs = commands.map(command => ({ id: command.id, version: command.version }));
    const context: AgentCommandRunContext = {
      approval: { approval_id: "resource-grant", approved_commands: refs, budget: { max_approval_points: 0, max_cost_microunits: 0, max_time_ms: 60_000, max_tool_calls: 32 }, bundle_digest: "a".repeat(64) },
      autonomy: { allow_safe_local_reads: true, allow_safe_local_writes: true, max_parallel_workers: 1 }, signal: new AbortController().signal,
      task: { id: `agtask_${"a".repeat(32)}`, goal: "维护当前创作资源", allowed_commands: refs, allocated_write_paths: [], depends_on: [], max_retries: 0, max_turns: 3, required_artifact_kinds: ["resource-receipt"], skill: { id: "resource-management", version: "1.0.0" }, worker_role: "creator" },
    };
    const request = (id: string, input: unknown, key = id) => ({ schema_version: 1 as const, task_id: context.task.id, command_id: `cmd_${hash(key).slice(0, 32)}`, command: { id, version: "1.0.0" as const }, input: registry.validateInput({ id, version: "1.0.0" }, input), ...(commands.find(c => c.id === id)!.idempotency === "keyed" ? { idempotency_key: hash(key) } : {}) });
    const call = async (id: string, input: unknown, key = id, recovering = false) => {
      const result = await registry.executeCreation(request(id, input, key), context, recovering);
      return result.output;
    };
    return { registry, commands, owners, toolkit, context, request, call };
  };
  return { root, files, open };
}
function ok(result: unknown): any {
  expect(result).toMatchObject({ status: "ok" });
  return (result as { value: unknown }).value;
}

it("keeps a post-commit missing knowledge attachment uncertain without repeating validation on lookup", async () => {
  const test = await setup(), app = test.open(), owner = identity("knowledge");
  const collection = ok(await app.call("resources.knowledge.mutate", createIntent("knowledge", { schema_version: 1, subtype: "collection", description: "研究集合" }, "knowledge.collection"), "collection")).receipt.resource_ref;
  const attachment = unwrapResource(await test.files.put(access, owner, { media_type: "text/plain", bytes: new TextEncoder().encode("原始资料") }));
  const body = { schema_version: 1, subtype: "document", collection, source: { origin: { kind: "authored", description: "settlement fault" }, snapshot: attachment, captured_at: timestamp, attribution: "test", usage: { state: "unknown" } }, interpretation: "source_material", evidence: { authority: { level: "unassessed", rationale: "" }, inference: null, assessments: [], human_reviews: [] }, sections: [{ id: "full", title: "原文", format: "text", content: attachment }] };
  ok(await app.call("resources.knowledge.mutate", createIntent("knowledge", body)));
  const before = ok(await app.call("resources.get", { identity: owner }));
  await rm(join(test.root, "resource-knowledge-files-v1", recordFileName(attachment.id)));
  const input = { schema_version: 1, action: "validate", identity: owner, expected_revision: 0, expected_state_revision: before.state.state_revision, reason: "验证已登记资料" };
  const request = app.request("resources.knowledge.mutate", input, "missing-attachment-validation");
  expect(await app.registry.executeCreation(request, app.context, false)).toMatchObject({ status: "unknown", output: { status: "error", error: { code: "recovery_required", message: expect.stringContaining("not_found") } } });
  const after = ok(await app.call("resources.get", { identity: owner }));
  expect(after.state.state_revision).toBe(before.state.state_revision + 1);
  expect(after.state.status.validation.state).toBe("pending");
  const saved = await savedResourceFiles(test.root), next = test.open();
  next.owners.knowledge.mutate = async () => { throw Error("No repeated validation during lookup"); };
  expect(await next.registry.lookupCreation(request, next.context)).toBeUndefined();
  expect(await next.registry.executeCreation(request, next.context, true)).toMatchObject({ status: "unknown" });
  expect(await savedResourceFiles(test.root)).toEqual(saved);
});

it("uses all four concrete owners and exposes typed portable model inputs without authority fields", async () => {
  const app = (await setup()).open();
  const bodies = { memory, knowledge: { schema_version: 1, subtype: "collection", description: "研究资料" }, skill: skill(), style: source().body };
  for (const kind of ["memory", "knowledge", "skill", "style"] as const) {
    const command = `resources.${kind}.mutate`;
    const receipt = ok(await app.call(command, createIntent(kind, bodies[kind]))).receipt;
    expect(receipt.resource_ref).toMatchObject({ kind, revision: 0 });
    const current = ok(await app.call("resources.get", { identity: identity(kind) }));
    expect(current.metadata.origin).toBe("agent"); expect(current.body).toBeUndefined();
    const page = ok(await app.call("resources.read", { ref: receipt.resource_ref, offset: 0, limit: 65_536 }));
    expect(JSON.parse(page.text)).toEqual(bodies[kind]);
    const definition = app.commands.find(c => c.id === command)!;
    expect(definition.inputSchema.safeParse({ ...createIntent(kind, bodies[kind]), actor: "system" }).success).toBe(false);
    expect(definition.inputSchema.safeParse(createIntent(kind === "memory" ? "knowledge" : "memory", bodies[kind])).success).toBe(false);
  }
  const descriptors = app.registry.creationDescriptors(app.context.task.allowed_commands);
  const shape = JSON.stringify(descriptors.find(d => d.tool.id === "resources.skill.mutate")!.input_schema);
  expect(shape).toContain("manifest"); expect(shape).toContain("examples"); expect(shape).toContain("expected_revision");
  expect(shape).not.toContain("operation_id"); expect(shape).not.toContain("admitted_at");
});

it("recovers the original durable operation after a lost acknowledgement and service reconstruction", async () => {
  const test = await setup({ loseReply: true }); const first = test.open();
  const intent = createIntent("memory", memory);
  expect(ok(await first.call("resources.memory.mutate", intent, "original")).receipt.committed_at).toBe(timestamp);
  const next = test.open("2026-09-09T00:00:00Z");
  const recovered = ok(await next.call("resources.memory.mutate", intent, "original", true));
  expect(recovered.receipt.resource_ref.revision).toBe(0);
  expect(recovered.receipt.committed_at).toBe(timestamp);
  const replay = ok(await test.open().call("resources.memory.mutate", intent, "original", true));
  expect(replay.receipt).toEqual(recovered.receipt);
  const conflict = await test.open().call("resources.memory.mutate", createIntent("memory", { ...memory, content: "不同内容" }), "original", true);
  expect(conflict).toMatchObject({ status: "error", error: { code: "operation_conflict" } });
  expect(ok(await next.call("resources.history", { identity: identity("memory"), limit: 64 })).items).toHaveLength(1);
});

it("reads exact historical Unicode body pages without following a new current revision", async () => {
  const app = (await setup()).open(); const original = ok(await app.call("resources.memory.mutate", createIntent("memory", memory))).receipt.resource_ref;
  ok(await app.call("resources.memory.mutate", { ...createIntent("memory", { ...memory, content: "新的候选" }), action: "update", expected_revision: 0 }, "edit"));
  let text = "", offset = 0;
  for (;;) {
    const page = ok(await app.call("resources.read", { ref: original, offset, limit: 7 }));
    expect(page.ref).toEqual(original); expect(page.current_state.ref.revision).toBe(1); expect(page.recorded_state.ref).toEqual(original);
    expect(new TextEncoder().encode(page.text).byteLength).toBeLessThanOrEqual(7);
    text += page.text; if (page.next_offset === undefined) break; expect(page.next_offset).toBeGreaterThan(offset); offset = page.next_offset;
  }
  expect(JSON.parse(text)).toEqual(memory);
  const full = new TextEncoder().encode(JSON.stringify(memory)); const split = full.findIndex(byte => (byte & 0xc0) === 0x80);
  expect(await app.call("resources.read", { ref: original, offset: split, limit: 7 })).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  expect(await app.call("resources.read", { ref: { ...original, digest: "f".repeat(64) }, offset: 0, limit: 64 })).toMatchObject({ status: "error" });
});

it("reads knowledge and skill text beyond the first 64 KiB through exact controlled source references", async () => {
  const test = await setup(); const app = test.open();
  const collection = ok(await app.call("resources.knowledge.mutate", createIntent("knowledge", { schema_version: 1, subtype: "collection", description: "完整资料" }, "knowledge.collection"))).receipt.resource_ref;
  const text = "\uFEFF" + "长文🙂。".repeat(8_000) + "结尾证据";
  const attachment = unwrapResource(await test.files.put(access, identity("knowledge"), { media_type: "text/plain", bytes: new TextEncoder().encode(text) }));
  const body = { schema_version: 1, subtype: "document", collection, source: { origin: { kind: "authored", description: "测试完整文本" }, snapshot: attachment, captured_at: timestamp, attribution: "test fixture", usage: { state: "unknown" } }, interpretation: "source_material", evidence: { authority: { level: "unassessed", rationale: "" }, inference: null, assessments: [], human_reviews: [] }, sections: [{ id: "full", title: "全文", format: "text", content: attachment }] };
  const ref = ok(await app.call("resources.knowledge.mutate", createIntent("knowledge", body), "document")).receipt.resource_ref;
  const first = ok(await app.call("resources.knowledge.read-section", { ref, section_id: "full", offset: 0, limit: 65_536 }));
  const second = ok(await app.call("resources.knowledge.read-section", { ref, section_id: "full", offset: first.next_offset, limit: 65_536 }));
  expect(first.text + second.text).toBe(text); expect(second.text).toContain("结尾证据"); expect(second.next_offset).toBeUndefined();
  const current = ok(await app.call("resources.get", { identity: identity("knowledge") }));
  const validated = ok(await app.call("resources.knowledge.mutate", { schema_version: 1, action: "validate", identity: identity("knowledge"), expected_revision: 0, expected_state_revision: current.state.state_revision, reason: "验证实际来源" }, "validate-document"));
  expect(validated.completion_receipt.result.validation).toBe("passed");
  const beforeIndex = ok(await app.call("resources.get", { identity: identity("knowledge") }));
  const projected = ok(await app.call("resources.knowledge.mutate", { schema_version: 1, action: "rebuild_projection", identity: identity("knowledge"), expected_revision: 0, expected_state_revision: beforeIndex.state.state_revision, reason: "为完整文档建立派生索引" }, "index-document"));
  expect(projected.completion_receipt.result.projection).toBe("ready");
  const found = ok(await app.call("resources.knowledge.search", { ref, query: { query: "结尾证据", limit: 1 } }));
  expect(found.indexed).toBe(true); expect(found.items[0].text).toContain("结尾证据"); expect(found.items[0].citation.resource_ref).toEqual(ref);
  const skillFile = unwrapResource(await test.files.put(access, identity("skill"), { media_type: "text/markdown", bytes: new TextEncoder().encode(text) }));
  const skillRef = ok(await app.call("resources.skill.mutate", createIntent("skill", skill([{ path: "references/full.md", encoding: "utf8", ref: skillFile }])))).receipt.resource_ref;
  const a = ok(await app.call("resources.skill.read-file", { ref: skillRef, path: "references/full.md", offset: 0, limit: 65_536 }));
  const b = ok(await app.call("resources.skill.read-file", { ref: skillRef, path: "references/full.md", offset: a.next_offset, limit: 65_536 }));
  expect(a.text + b.text).toBe(text); expect(b.source).toEqual(skillFile);
  expect(await app.call("resources.skill.read-file", { ref: skillRef, path: "references/missing.md", offset: 0, limit: 64 })).toMatchObject({ status: "error", error: { code: "not_found" } });
});

it("preserves system protection, trusted project isolation and command grants", async () => {
  const app = (await setup()).open();
  expect(await app.call("resources.memory.mutate", createIntent("memory", memory, "memory.builtin"))).toMatchObject({ status: "error", error: { code: "protected_resource" } });
  const other = { kind: "project", project_id: `project_${"b".repeat(26)}` } as const;
  const foreign = { ...createIntent("memory", memory), identity: { ...identity("memory"), scope: other } };
  expect(await app.call("resources.memory.mutate", foreign, "foreign")).toMatchObject({ status: "error", error: { code: "scope_denied" } });
  const privateApp = (await setup({ scope: other, allowGlobal: false })).open();
  expect(await privateApp.call("resources.memory.mutate", createIntent("memory", memory))).toMatchObject({ status: "error", error: { code: "scope_denied" } });
  const request = app.request("resources.memory.mutate", createIntent("memory", memory));
  await expect(app.registry.executeCreation(request, { ...app.context, approval: { ...app.context.approval, approved_commands: [] } }, false)).rejects.toThrow("approved command grant");
  await expect(app.registry.executeCreation(request, { ...app.context, autonomy: { ...app.context.autonomy, allow_safe_local_writes: false } }, false)).rejects.toThrow("local writes");
  await expect(app.registry.executeCreation(request, { ...app.context, signal: AbortSignal.abort() }, false)).rejects.toThrow();
});

it("exposes saved versus usable status, changes and defaults without fabricating validation", async () => {
  const app = (await setup()).open();
  const original = ok(await app.call("resources.skill.mutate", createIntent("skill", skill()))).receipt.resource_ref as ResourceRevisionRef;
  const current = ok(await app.call("resources.get", { identity: identity("skill") }));
  const validation = ok(await app.call("resources.skill.mutate", { schema_version: 1, action: "validate", identity: identity("skill"), expected_revision: 0, expected_state_revision: current.state.state_revision, reason: "编译并评估实际样例" }, "validate"));
  expect(validation).toMatchObject({ settlement: "settled", completion_receipt: { result: { validation: "pending", enabled: false } } });
  expect(await app.call("resources.skill.mutate", { schema_version: 1, action: "set_default", change: { slot: { scope, kind: "skill", purpose: "script" }, expected_revision: null, target: original }, reason: "不能采用尚未评估的方法" }, "default")).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  const page = ok(await app.call("resources.list", { scope, kinds: ["skill"], query: "创作", lifecycle: "live", defaults_only: false, limit: 1 }));
  expect(page.items).toHaveLength(1); expect(page.items[0].status.effective_ref).toBeNull();
  expect(ok(await app.call("resources.changes", { scope, after_revision: 0, limit: 64 })).items.length).toBeGreaterThan(0);
  expect(ok(await app.call("resources.get-default", { scope, kind: "skill", purpose: "script" }))).toBeNull();
});

it("routes custom defaults, clone, lifecycle and historical content restoration through the same owner", async () => {
  const app = (await setup()).open();
  const body = { schema_version: 1, subtype: "collection", description: "第一版研究范围" };
  const original = ok(await app.call("resources.knowledge.mutate", createIntent("knowledge", body))).receipt.resource_ref;
  const mutate = (input: unknown, key: string) => app.call("resources.knowledge.mutate", input, key);
  const action = async (action: string, extras: Record<string, unknown> = {}) => {
    const head = ok(await app.call("resources.get", { identity: identity("knowledge") }));
    return mutate({ schema_version: 1, action, identity: identity("knowledge"), expected_revision: head.metadata.ref.revision, expected_state_revision: head.state.state_revision, reason: "按当前版本维护资料", ...extras }, `${action}-${head.state.state_revision}`);
  };
  ok(await action("validate"));
  const slot = { scope, kind: "knowledge", purpose: "research" };
  const bound = ok(await mutate({ schema_version: 1, action: "set_default", change: { slot, expected_revision: null, target: original }, reason: "保存研究默认资料" }, "bind-default"));
  expect(ok(await app.call("resources.get-default", slot)).target).toEqual(original);
  expect(await action("trash")).toMatchObject({ status: "error", error: { code: "dependency_conflict" } });
  const cloned = ok(await mutate({ schema_version: 1, action: "clone", identity: identity("knowledge", "knowledge.clone"), source: original, reason: "复制后独立编辑" }, "clone"));
  expect(cloned.receipt.resource_ref.id).toBe("knowledge.clone");
  ok(await mutate({ schema_version: 1, action: "set_default", change: { slot, expected_revision: bound.receipt.default_bindings[0].revision, target: null }, reason: "清除依赖以移入回收站" }, "clear-default"));
  ok(await action("set_enabled", { enabled: false }));
  ok(await action("trash")); expect(ok(await app.call("resources.get", { identity: identity("knowledge") })).state.status.lifecycle).toBe("trashed");
  ok(await action("restore"));
  ok(await mutate({ ...createIntent("knowledge", { ...body, description: "第二版" }), action: "update", expected_revision: 0 }, "edit"));
  expect(await mutate({ ...createIntent("knowledge", body), action: "update", expected_revision: 0 }, "stale-edit")).toMatchObject({ status: "error", error: { code: "revision_conflict" } });
  ok(await action("restore_content_version", { source: original }));
  const current = ok(await app.call("resources.get", { identity: identity("knowledge") }));
  expect(current.metadata.ref.revision).toBe(2);
  expect(JSON.parse(ok(await app.call("resources.read", { ref: current.metadata.ref, offset: 0, limit: 65_536 })).text)).toEqual(body);
});

it("preserves a real dependency error and never replays an uncommitted deletion on recovery", async () => {
  const test = await setup(); const app = test.open();
  const collectionIdentity = identity("knowledge", "knowledge.collection");
  const collection = ok(await app.call("resources.knowledge.mutate", createIntent("knowledge", { schema_version: 1, subtype: "collection", description: "研究集合" }, collectionIdentity.id))).receipt.resource_ref;
  const attachment = unwrapResource(await test.files.put(access, identity("knowledge"), { media_type: "text/plain", bytes: new TextEncoder().encode("实际引用集合的资料") }));
  const document = { schema_version: 1, subtype: "document", collection, source: { origin: { kind: "authored", description: "依赖回归测试" }, snapshot: attachment, captured_at: timestamp, attribution: "test fixture", usage: { state: "unknown" } }, interpretation: "source_material", evidence: { authority: { level: "unassessed", rationale: "" }, inference: null, assessments: [], human_reviews: [] }, sections: [{ id: "full", title: "资料", format: "text", content: attachment }] };
  ok(await app.call("resources.knowledge.mutate", createIntent("knowledge", document), "dependent-document"));
  const before = ok(await app.call("resources.get", { identity: collectionIdentity }));
  const intent = { schema_version: 1, action: "trash", identity: collectionIdentity, expected_revision: 0, expected_state_revision: before.state.state_revision, reason: "不能删除仍被引用的集合" };
  const failed = await app.call("resources.knowledge.mutate", intent, "delete-collection");
  expect(failed).toMatchObject({ status: "error", error: { code: "dependency_conflict", conflicts: [identity("knowledge")], default_conflicts: [] } });
  const actual = failed as { error: { conflicts: unknown[] } };
  expect(actual.error.conflicts).toEqual([identity("knowledge")]);
  const next = test.open();
  const documentState=ok(await app.call("resources.get",{identity:identity("knowledge")}));
  ok(await app.call("resources.knowledge.mutate",{schema_version:1,action:"trash",identity:identity("knowledge"),expected_revision:0,expected_state_revision:documentState.state.state_revision,reason:"Explicitly remove the dependent document"},"remove-reference"));
  const recovered=await next.registry.executeCreation(next.request("resources.knowledge.mutate",intent,"delete-collection"),next.context,true);
  expect(recovered.status).toBe("unknown");
  expect(next.commands.find(command => command.id === "resources.knowledge.mutate")!.outputSchema.safeParse(failed).success).toBe(true);
  expect(ok(await next.call("resources.get", { identity: collectionIdentity }))).toEqual(before);
});

it("looks up original receipts without executing absent operations or replaying effects", async () => {
  const test = await setup(); const app = test.open();
  const command = "resources.memory.mutate", intent = createIntent("memory", memory);
  const request = app.request(command, intent, "lookup-original");
  expect(await app.registry.lookupCreation(request, app.context)).toBeUndefined();
  expect(unwrapResource(await app.owners.memory.get(access, identity("memory")))).toBeUndefined();
  const original = await app.call(command, intent, "lookup-original");
  const current = ok(await app.call("resources.get", { identity: identity("memory") }));
  const validate = { schema_version: 1, action: "validate", identity: identity("memory"), expected_revision: 0, expected_state_revision: current.state.state_revision, reason: "验证" };
  const validation = await app.call(command, validate, "lookup-validation");
  await app.call(command, { ...intent, action: "update", expected_revision: 0, body: { ...memory, content: "后续修改" } }, "later-edit");
  const next = test.open("2026-09-09T00:00:00Z");
  next.owners.memory.mutate = async () => { throw new Error("lookup must never mutate"); };
  expect(await next.registry.lookupCreation(request, next.context)).toEqual({ status: "succeeded", output: original });
  expect(await next.registry.lookupCreation(next.request(command, validate, "lookup-validation"), next.context)).toEqual({ status: "succeeded", output: validation });
  expect(await next.registry.lookupCreation(next.request(command, { ...intent, body: { ...memory, content: "changed original" } }, "lookup-original"), next.context)).toMatchObject({ status: "failed", output: { status: "error", error: { code: "operation_conflict" } } });
});

async function savedResourceFiles(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      result[path] = createHash("sha256").update(await readFile(path)).digest("hex");
    }
  }
  return result;
}

it("keeps receipt lookup read-only for lost acknowledgements and unresolved projections", async () => {
  const test = await setup({ loseReply: true }); const app = test.open();
  const command = "resources.memory.mutate", intent = createIntent("memory", memory);
  expect(await app.call(command, intent, "lost")).toMatchObject({ status: "ok" });
  const next = test.open();
  const before = await savedResourceFiles(test.root);
  const recovered = await next.registry.lookupCreation(next.request(command, intent, "lost"), next.context);
  expect(recovered).toMatchObject({ status: "succeeded", output: { status: "ok", value: { settlement: "not_required", receipt: { committed_at: timestamp } } } });
  expect(await savedResourceFiles(test.root)).toEqual(before);
  const fresh = createIntent("memory", memory, "memory.unstarted");
  expect(await next.registry.lookupCreation(next.request(command, fresh, "unstarted"), next.context)).toBeUndefined();
  expect(await savedResourceFiles(test.root)).toEqual(before);
  const styleCommand = "resources.style.mutate";
  await next.call(styleCommand, createIntent("style", source().body), "style-create");
  const initialStyle = ok(await next.call("resources.get", { identity: identity("style") }));
  ok(await next.call(styleCommand, { schema_version: 1, action: "validate", identity: identity("style"), expected_revision: 0, expected_state_revision: initialStyle.state.state_revision, reason: "验证后再投影" }, "style-validate"));
  const current = ok(await next.call("resources.get", { identity: identity("style") }));
  const projection = { schema_version: 1, action: "rebuild_projection", identity: identity("style"), expected_revision: 0, expected_state_revision: current.state.state_revision, reason: "等待渲染能力" };
  const pending = ok(await next.call(styleCommand, projection, "style-projection"));
  expect(pending.settlement).toBe("pending");
  const pendingFiles = await savedResourceFiles(test.root);
  next.owners.style.mutate = async () => { throw new Error("lookup must not project"); };
  expect(await next.registry.lookupCreation(next.request(styleCommand, projection, "style-projection"), next.context)).toBeUndefined();
  expect(await savedResourceFiles(test.root)).toEqual(pendingFiles);
});

it("does not commit an admitted operation while looking up its missing receipt", async () => {
  const test = await setup({ interruptCommit: true }), app = test.open();
  const command = "resources.memory.mutate", intent = createIntent("memory", memory);
  expect(await app.call(command, intent, "prepared")).toMatchObject({ status: "error" });
  const before = await savedResourceFiles(test.root);
  expect(Object.keys(before).length).toBeGreaterThan(0);
  expect(await app.registry.lookupCreation(app.request(command, intent, "prepared"), app.context)).toBeUndefined();
  expect(await savedResourceFiles(test.root)).toEqual(before);
  expect(unwrapResource(await app.owners.memory.get(access, identity("memory")))).toBeUndefined();
});

it("resolves an eligible exact or default resource through the actual read-only Agent tool", async () => {
  const test = await setup(), app = test.open(), command = "resources.knowledge.mutate";
  const created = ok(await app.call(command, createIntent("knowledge", { schema_version: 1, subtype: "collection", description: "研究资料" }), "resolve-create")).receipt;
  const ref = created.resource_ref;
  await app.call(command, { schema_version: 1, action: "validate", identity: identity("knowledge"), expected_revision: 0, expected_state_revision: created.state_revision, reason: "验证资料集合" }, "resolve-validate");
  const slot = { scope, kind: "knowledge", purpose: "research" };
  const bound = ok(await app.call(command, { schema_version: 1, action: "set_default", change: { slot, expected_revision: null, target: ref }, reason: "设为研究默认" }, "resolve-default")).receipt.default_bindings[0];
  const before = await savedResourceFiles(test.root);
  const resolved = ok(await app.call("resources.resolve", { kind: "default", resource_kind: "knowledge", purpose: "research" }));
  expect(resolved).toEqual({ ref, from: { kind: "default", binding: bound } });
  expect(ok(await app.call("resources.resolve", { kind: "exact", ref }))).toEqual({ ref, from: { kind: "exact" } });
  expect(ok(await app.call("resources.resolve", { kind: "default", resource_kind: "knowledge", purpose: "missing" }))).toBeNull();
  const definition = app.commands.find(item => item.id === "resources.resolve")!;
  expect(definition).toMatchObject({ sideEffect: "local-read", approval: "never", idempotency: "safe" });
  expect(definition.lookup).toBeUndefined();
  expect(resolved).not.toHaveProperty("body");
  expect(await savedResourceFiles(test.root)).toEqual(before);
});

it("constructs only read operations without mutation or evaluation owner ports", async () => {
  const test = await setup(), app = test.open();
  const original = ok(await app.call("resources.memory.mutate", createIntent("memory", memory), "readonly-source")).receipt.resource_ref;
  const isSystemId = () => false;
  const repository = <T>(kind: ResourceIdentity["kind"], body: z.ZodType<T>) => new FileResourceOwnerRepository({ root: test.root, kind, body, isSystemId });
  const knowledge = repository("knowledge", knowledgeResourceBodySchema);
  const toolkit = createResourceToolkit({ mode: "read", files: test.files,
    catalog: new FileResourceCatalog({ root: test.root, describe: value => ({ ...value.metadata, state_revision: value.state.state_revision, status: value.state.status, default_bindings: [...value.defaults], system_protected: false, allowed_operations: [...resourceOperationSchema.options], restrictions: [] }) }),
    owners: {
      memory: repository("memory", memoryResourceBodySchema),
      skill: repository("skill", skillResourceBodySchema),
      style: repository("style", styleProfileBodySchema),
      knowledge: { get: knowledge.get.bind(knowledge), readRevision: knowledge.readRevision.bind(knowledge), readVersion: knowledge.readVersion.bind(knowledge), history: knowledge.history.bind(knowledge), readSection: app.owners.knowledge.readSection.bind(app.owners.knowledge), search: app.owners.knowledge.search.bind(app.owners.knowledge) },
    },
  });
  expect(toolkit.operations.every(operation => operation.effect === "read")).toBe(true);
  expect(toolkit.operations.some(operation => operation.id.endsWith(".mutate"))).toBe(false);
  const commands = createResourceAgentCommands({ toolkit, access: async () => access, now: () => timestamp });
  const registry = new AgentCommandRegistry(commands);
  const request = app.request("resources.read", { ref: original, offset: 0, limit: 65_536 });
  const before = await savedResourceFiles(test.root);
  const result = await registry.executeCreation(request, app.context, false);
  expect(result.status).toBe("succeeded");
  expect(JSON.parse(ok(result.output).text)).toEqual(memory);
  expect(await savedResourceFiles(test.root)).toEqual(before);
});

it("keeps the complete asynchronous resource invocation in its original execution phase", async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  const storage = new AsyncLocalStorage<{ context: import("@onepix/agent-execution").AgentCommandExecutionContext; phase: string }>();
  const app = (await setup()).open();
  const stages: string[] = [];
  const observe = async (stage: string) => { await Promise.resolve(); const current = storage.getStore(); expect(current).toBeDefined(); stages.push(`${current!.phase}:${stage}`); return current!; };
  const commands = createResourceAgentCommands({
    toolkit: { operations: app.toolkit.operations.map(operation => ({ ...operation,
      async execute(input, context) { await observe("owner-before"); const result = await operation.execute(input, context); await observe("owner-after"); return result; },
      ...(operation.lookup ? { async lookup(input: unknown, context: import("@onepix/library-management").ResourceToolkitContext) { await observe("lookup-before"); const result = await operation.lookup!(input, context); await observe("lookup-after"); return result; } } : {}),
    })) },
    async access(context) { const current = await observe("access"); expect(current.context).toBe(context); return access; },
    now() { const current = storage.getStore(); expect(current).toBeDefined(); stages.push(`${current!.phase}:timestamp`); return timestamp; },
    withinExecution(context, phase, invoke) { expect(storage.getStore()).toBeUndefined(); stages.push(`${phase}:hook`); return storage.run({ context, phase }, invoke); },
  });
  const command = commands.find(item => item.id === "resources.memory.mutate")!;
  const input = createIntent("memory", memory), request = app.request(command.id, input, "hook-phases"), context = { ...app.context, request };
  const output = await command.execute(input, context);
  expect(await command.lookup!(input, context)).toEqual({ status: "succeeded", output });
  expect(await command.reconcile!(input, context)).toEqual({ status: "succeeded", output });
  expect(stages).toEqual([
    "execute:hook", "execute:access", "execute:timestamp", "execute:owner-before", "execute:owner-after",
    "lookup:hook", "lookup:access", "lookup:timestamp", "lookup:lookup-before", "lookup:lookup-after",
    "lookup:hook", "lookup:access", "lookup:timestamp", "lookup:lookup-before", "lookup:lookup-after",
  ]);
  expect(storage.getStore()).toBeUndefined();
});

it("isolates overlapping resource command contexts through access and owner awaits", async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  const storage = new AsyncLocalStorage<import("@onepix/agent-execution").AgentCommandExecutionContext>();
  const app = (await setup()).open();
  let arrived = 0; let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const observed: string[] = [];
  const commands = createResourceAgentCommands({
    toolkit: { operations: app.toolkit.operations.map(operation => ({ ...operation, async execute(input, context) {
      const original = storage.getStore()!; expect(original).toBeDefined(); await Promise.resolve();
      const result = await operation.execute(input, context); expect(storage.getStore()).toBe(original); observed.push(original.request.command_id); return result;
    } })) },
    async access(context) { expect(storage.getStore()).toBe(context); if (++arrived === 2) release(); await gate; expect(storage.getStore()).toBe(context); return access; },
    now: () => timestamp,
    withinExecution(context, _phase, invoke) { return storage.run(context, invoke); },
  });
  const command = commands.find(item => item.id === "resources.get")!, input = { identity: identity("memory") };
  const contexts = ["first", "second"].map(key => ({ ...app.context, request: app.request(command.id, input, key) }));
  await Promise.all(contexts.map(context => command.execute(input, context)));
  expect(observed.sort()).toEqual(contexts.map(context => context.request.command_id).sort());
  expect(storage.getStore()).toBeUndefined();
});

it.each(["access", "timestamp", "owner", "lookup"])("cleans up the resource invocation scope after a %s error", async stage => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  const storage = new AsyncLocalStorage<string>();
  const app = (await setup()).open();
  const fail = () => { expect(storage.getStore()).toBe(stage === "lookup" ? "lookup" : "execute"); throw Error(`failed-${stage}`); };
  const commands = createResourceAgentCommands({
    toolkit: { operations: app.toolkit.operations.map(operation => ({ ...operation,
      async execute(input, context) { await Promise.resolve(); if (stage === "owner") fail(); return operation.execute(input, context); },
      ...(operation.lookup ? { async lookup() { await Promise.resolve(); return fail(); } } : {}),
    })) },
    async access() { await Promise.resolve(); if (stage === "access") fail(); return access; },
    now() { if (stage === "timestamp") fail(); return timestamp; },
    withinExecution(_context, phase, invoke) { return storage.run(phase, invoke); },
  });
  const command = commands.find(item => item.id === "resources.memory.mutate")!, input = createIntent("memory", memory), context = { ...app.context, request: app.request(command.id, input) };
  await expect(stage === "lookup" ? command.lookup!(input, context) : command.execute(input, context)).rejects.toThrow(`failed-${stage}`);
  expect(storage.getStore()).toBeUndefined();
});

it.each(["memory","knowledge","skill","style"] as const)("reports real %s owner denials as failed creator observations",async kind=>{
 const app=(await setup({allowGlobal:false})).open(),bodies={memory,knowledge:{schema_version:1,subtype:"collection",description:"Research"},skill:skill(),style:source().body};
 const result=await app.registry.executeCreation(app.request(`resources.${kind}.mutate`,createIntent(kind,bodies[kind]),`deny-${kind}`),app.context,false);
 expect(result).toMatchObject({status:"failed",output:{status:"error",error:{code:"scope_denied"}}});
});
it("reports a real stale resource update as recoverable failure without changing its history",async()=>{
 const app=(await setup()).open(),command="resources.memory.mutate";
 await app.call(command,createIntent("memory",memory),"initial");
 const result=await app.registry.executeCreation(app.request(command,{...createIntent("memory",memory),action:"update",expected_revision:42},"stale"),app.context,false);
 expect(result).toMatchObject({status:"failed",output:{status:"error",error:{code:"revision_conflict"}}});
 expect(ok(await app.call("resources.history",{identity:identity("memory"),limit:64})).items).toHaveLength(1);
});

it("never creates an absent resource while reconciling an original command",async()=>{
 const test=await setup(),app=test.open(),request=app.request("resources.memory.mutate",createIntent("memory",memory),"never-dispatched");
 const before=await savedResourceFiles(test.root);
 expect(await app.registry.executeCreation(request,app.context,true)).toMatchObject({status:"unknown"});
 expect(await savedResourceFiles(test.root)).toEqual(before);
 expect(unwrapResource(await app.owners.memory.get(access,identity("memory")))).toBeUndefined();
});

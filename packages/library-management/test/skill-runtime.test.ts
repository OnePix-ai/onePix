import { createHash } from "node:crypto";
import { mkdtemp, rm, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { canonicalCreationValue, type ResourceMutationContext, type ResourceResult } from "@onepix/application";
import type { ResourceRevisionRef, ResourceScope } from "@onepix/domain";
import { FileResourceOwnerRepository, FileResourceIntentAdmissionStore, FileResourceAttachmentStore } from "@onepix/persistence";
import { compileSkillBundleV2 } from "@onepix/skills";
import { TaskBoundSkillRuntime, type SkillRuntimeGrants, type SkillEffectiveSource } from "../src/index.js";
import { ToolRegistry } from "@onepix/tools";
import { SkillResourceOwner, skillResourceBodySchema, type SkillResourceBody, type SkillRuntimePort } from "../src/skill-owner.js";
import { requireSkillRuntimeGrants } from "../src/skill-runtime.js";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const globalScope = { kind: "global" } as const;
const context = (name: string, scope: ResourceScope = globalScope): ResourceMutationContext => ({ actor: "agent", task_scope: scope, allow_global: true, operation_id: `resource_operation_${name}`, timestamp: "2026-09-09T03:00:00Z" });
function value<T>(result: ResourceResult<T>): T { expect(result.status, JSON.stringify(result)).toBe("ok"); if (result.status !== "ok") throw Error(JSON.stringify(result.error)); return result.value; }
const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const permissions = { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] };
it("refuses an effect method when the original task has no matching owner availability", () => {
  const method = body("effect-method").manifest;
  const typed = { ...method, effect_requirements: { schema_version: 1 as const, research: { network: { kind: "public_only" as const }, actions: ["web.search" as const] } } };
  expect(() => requireSkillRuntimeGrants(typed, { capabilities: ["text"], permissions })).toThrow(/capability_unavailable|unsupported_permission_projection/);
});
it("refuses a trial output containing a protected descendant", () => {
  const method = body("workspace-method").manifest;
  const typed = { ...method, capabilities: ["authoring.workspace"], effect_requirements: { schema_version: 1 as const, workspace: { read_operations: [], write_operations: ["write" as const], write_scope: "trial-output" as const } } };
  const workspace = { root_id: "root_global", grant_id: "grant_original", revision: 0, revoked: false, output_prefix: "onepix-output/task_a", trial_output_prefix: "onepix-output/task_a/skill-trials/trial_a", readable_prefixes: [""], writable_prefixes: ["onepix-output/task_a"], protected_prefixes: ["onepix-output/task_a/skill-trials/trial_a/private"], operations: ["write" as const] };
  expect(() => requireSkillRuntimeGrants(typed, { capabilities: ["authoring.workspace"], permissions, commands: [{ id: "workspace.write", version: "1.0.0" }], effect_availability: { schema_version: 1, workspace } })).toThrow(/scope_denied/);
});
it("refuses Skill write availability across a denied trial descendant and read availability after all reads are disabled", () => {
  const method = body("workspace-path-method").manifest;
  const workspace = { root_id: "root_global", grant_id: "grant_original", revision: 2, revoked: false, output_prefix: "onepix-output/task_a", readable_prefixes: [""], writable_prefixes: ["onepix-output/task_a"], protected_prefixes: [], operations: ["write" as const, "read" as const],
    path_permissions: [{ schema_version: 1 as const, path: "onepix-output/task_a/skill-trials/private", write: false }, { schema_version: 1 as const, path: "", read: false }] };
  const grants = { capabilities: ["authoring.workspace"], permissions, commands: [{ id: "workspace.write", version: "1.0.0" }, { id: "workspace.read", version: "1.0.0" }], effect_availability: { schema_version: 1 as const, workspace } };
  const typed = { ...method, capabilities: ["authoring.workspace"], effect_requirements: { schema_version: 1 as const, workspace: { read_operations: [], write_operations: ["write" as const], write_scope: "trial-output" as const } } };
  expect(() => requireSkillRuntimeGrants(typed, grants)).toThrow(/scope_denied/);
  expect(() => requireSkillRuntimeGrants({ ...typed, effect_requirements: { schema_version: 1, workspace: { read_operations: ["read"], write_operations: [] } } }, grants)).toThrow(/scope_denied/);
});
function body(id: string, deps: readonly ResourceRevisionRef[] = []): SkillResourceBody {
  return { schema_version: 1, manifest: { schema_version: 2, id, version: "1.0.0", description: "Keep exact facts", capabilities: ["text"], dependencies: { commands: [], skills: deps.map(ref => ({ id: ref.id, version: "1.0.0" })) }, permissions, execution: { worker_role: "editor", max_turns: 1, max_retries: 0, completion_artifact_kinds: ["text"] } }, markdown: `---\nname: ${id}\ndescription: Keep exact facts\n---\nKeep both original facts.`, files: [], resource_dependencies: [...deps], examples: [{ id: "facts", execution: { kind: "text" }, input: "A is red. B is blue.", criteria: [{ id: "facts", instruction: "Both facts remain." }] }] };
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "onepix-skill-runtime-")); roots.push(root);
  let count = 0;
  const state = { snapshotCalls: 0, failEvaluation: false };
  const tools = new ToolRegistry();
  let runtime: SkillRuntimePort = { snapshot: async () => { state.snapshotCalls++; return { tools, commands: [], skills: [], capabilities: ["text"], permissions }; } };
  const isSystemId = () => false;
  const files = new FileResourceAttachmentStore({ root, isSystemId });
  const owner = new SkillResourceOwner({ repository: new FileResourceOwnerRepository({ root, kind: "skill", body: skillResourceBodySchema, isSystemId }), admissions: new FileResourceIntentAdmissionStore({ root, kind: "skill", body: skillResourceBodySchema, isSystemId }), files, isSystemId, bytesDigest: { digest: async data => sha(data) }, digests: { digest: async data => sha(canonicalCreationValue(data)) }, runtime: { snapshot: (...args) => runtime.snapshot(...args) }, evaluation: { reconcile: async (_context, request) => ({ status: "ok", value: { ...request.binding, state: "completed", cases: request.examples.map(example => ({ id: example.id, checks: example.criteria.map(criterion => ({ id: criterion.id, passed: !state.failEvaluation, evidence: "Controlled original example judgment." })) })) } }) } });
  const next = (scope: ResourceScope = globalScope) => ({ ...context(`runtime_${++count}`, scope), allow_global_write: true });
  const validate = async (id: string, scope: ResourceScope = globalScope) => {
    const ctx = next(scope), identity = { kind: "skill" as const, id, scope }, current = value(await owner.get(ctx, identity))!;
    return value(await owner.mutate(ctx, { schema_version: 1, action: "validate", identity, expected_revision: current.state.ref.revision, expected_state_revision: current.state.state_revision, reason: "Verify original method" }));
  };
  const create = async (input: SkillResourceBody, scope: ResourceScope = globalScope, expected: "passed" | "failed" = "passed") => {
    const ctx = next(scope), identity = { kind: "skill" as const, id: input.manifest.id, scope };
    value(await owner.mutate(ctx, { schema_version: 1, action: "create", identity, fields: { name: input.manifest.id, summary: "Exact facts", applicability: { stages: ["script"], tags: [], languages: ["en"], condition: "Text editing" } }, body: input, reason: "Save original method" }));
    const result = await validate(identity.id, scope);
    expect(result.completion_receipt?.result, JSON.stringify(value(await owner.get(ctx, identity))!.state.status)).toMatchObject({ validation: expected });
    return value(await owner.get(ctx, identity))!.state.ref;
  };
  const disable = async (ref: ResourceRevisionRef) => {
    const ctx = next(ref.scope), current = value(await owner.get(ctx, { id: ref.id, kind: ref.kind, scope: ref.scope }))!;
    value(await owner.mutate(ctx, { schema_version: 1, action: "set_enabled", identity: { id: ref.id, kind: ref.kind, scope: ref.scope }, expected_revision: current.state.ref.revision, expected_state_revision: current.state.state_revision, enabled: false, reason: "Revoke original method" }));
  };
  return { root, state, tools, files, owner, next, validate, create, disable, setRuntime: (value: SkillRuntimePort) => { runtime = value; } };
}
it("reads exact live effective source without requesting runtime authority", async () => {
  const f = await fixture(), ref = await f.create(body("leaf"));
  const before = f.state.snapshotCalls;
  expect(f.owner).toHaveProperty("readEffectiveSource");
  const source = value(await f.owner.readEffectiveSource(context("read"), ref));
  expect(source?.ref).toEqual(ref); expect(source?.bundle.manifest.id).toBe("leaf"); expect(source?.resource_dependencies).toEqual([]);
  expect(f.state.snapshotCalls).toBe(before);
  await f.disable(ref); expect(value(await f.owner.readEffectiveSource(context("read"), ref))).toBeUndefined();
});

it("loads a real root dependency leaf chain through exact structural sources without recursion", async () => {
  const { TaskBoundSkillRuntime } = await import("../src/index.js");
  expect(TaskBoundSkillRuntime).toBeTypeOf("function");
  const f = await fixture();
  const runtime = new TaskBoundSkillRuntime({ bytesDigest: { digest: async bytes => sha(bytes) }, resolveGrants: async () => ({ tools: f.tools, commands: [], capabilities: ["text"], permissions }), sources: f.owner });
  f.setRuntime(runtime);
  const leaf = await f.create(body("leaf")), dependency = await f.create(body("dependency", [leaf])), root = await f.create(body("root", [dependency]));
  const loaded = value(await f.owner.loadEffective(context("load"), { kind: "skill", id: root.id, scope: root.scope }));
  expect(loaded?.ref).toEqual(root);
  const closure = await runtime.snapshot(context("load"), [dependency]);
  expect(closure.skills.map(entry => entry.ref.id).sort()).toEqual(["dependency", "leaf"]);
  await f.disable(leaf);
  await expect(runtime.snapshot(context("load"), [dependency])).rejects.toThrow(/effective/);
  expect((await f.owner.loadEffective(context("load"), { kind: "skill", id: root.id, scope: root.scope })).status).toBe("error");
});

function attach(f: Awaited<ReturnType<typeof fixture>>, scope: ResourceScope = globalScope) {
  const state: { grants: SkillRuntimeGrants | undefined; reads: number; hook?: () => Promise<void> } = { grants: { tools: f.tools, commands: [], capabilities: ["text"], permissions }, reads: 0 };
  const runtime = new TaskBoundSkillRuntime({ bytesDigest: { digest: async data => sha(data) }, resolveGrants: async ctx => {
    expect([{ actor: "agent", task_scope: scope, allow_global: true }, { actor: "agent", task_scope: scope, allow_global: true, allow_global_write: true }]).toContainEqual(ctx);
    return state.grants;
  }, sources: { readEffectiveSource: async (ctx, ref) => { state.reads++; const result = await f.owner.readEffectiveSource(ctx, ref); await state.hook?.(); return result; } } });
  f.setRuntime(runtime); return { runtime, state };
}
async function update(f: Awaited<ReturnType<typeof fixture>>, ref: ResourceRevisionRef, input: SkillResourceBody) {
  value(await f.owner.mutate(f.next(ref.scope), { schema_version: 1, action: "update", identity: { kind: "skill", id: ref.id, scope: ref.scope }, expected_revision: ref.revision, fields: { name: ref.id, summary: "Changed exact method", applicability: { stages: ["script"], tags: [], languages: ["en"], condition: "Text editing" } }, body: input, reason: "Save revised method" }));
  return f.validate(ref.id, ref.scope);
}
it("keeps last-good source but rejects the stale pin once another revision becomes effective", async () => {
  const f = await fixture(), { runtime } = attach(f), original = await f.create(body("leaf"));
  f.state.failEvaluation = true;
  expect((await update(f, original, { ...body("leaf"), markdown: body("leaf").markdown + "\nChanged method." })).completion_receipt?.result).toMatchObject({ validation: "failed", enabled: true });
  expect(value(await f.owner.readEffectiveSource(context("read"), original))?.ref).toEqual(original);
  expect((await runtime.snapshot(context("read"), [original])).skills[0]!.ref).toEqual(original);
  f.state.failEvaluation = false; await f.validate("leaf");
  expect(value(await f.owner.readEffectiveSource(context("read"), original))).toBeUndefined();
  await expect(runtime.snapshot(context("read"), [original])).rejects.toThrow(/effective/);
});
it("checks a transitive permission against current task grants instead of the root manifest", async () => {
  const f = await fixture(), { runtime, state } = attach(f);
  state.grants = { ...state.grants!, permissions: { ...permissions, browser: true } };
  const leafInput = body("leaf"); leafInput.manifest = { ...leafInput.manifest, permissions: { ...permissions, browser: true } };
  const leaf = await f.create(leafInput), dependency = await f.create(body("dependency", [leaf]));
  state.grants = { ...state.grants!, permissions };
  await expect(runtime.snapshot(context("read"), [dependency])).rejects.toThrow(/permissions/);
});
it("shares network case and workspace prefix containment while rejecting sibling prefixes", async () => {
  const f = await fixture(), { runtime, state } = attach(f), input = body("leaf");
  input.manifest = { ...input.manifest, permissions: { ...permissions, network_hosts: ["EXAMPLE.COM"], workspace_prefixes: ["notes/sub"] } };
  state.grants = { ...state.grants!, permissions: { ...permissions, network_hosts: ["example.com"], workspace_prefixes: ["notes/"] } };
  const ref = await f.create(input); expect((await runtime.snapshot(context("read"), [ref])).skills).toHaveLength(1);
  state.grants = { ...state.grants!, permissions: { ...permissions, network_hosts: ["example.com"], workspace_prefixes: ["note"] } };
  await expect(runtime.snapshot(context("read"), [ref])).rejects.toThrow(/permissions/);
});
it.each(["grant", "source"])("rejects %s revoked during an asynchronous original source read", async fault => {
  const f = await fixture(), { runtime, state } = attach(f), ref = await f.create(body("leaf"));
  let once = true;
  state.hook = async () => { if (!once) return; once = false; if (fault === "grant") state.grants = undefined; else await f.disable(ref); };
  await expect(runtime.snapshot(context("read"), [ref])).rejects.toThrow(fault === "grant" ? /grants/ : /effective/);
});
it("detaches required refs, context and granted arrays before source awaits", async () => {
  const f = await fixture(), { runtime, state } = attach(f), ref = await f.create(body("leaf"));
  const refs = [structuredClone(ref)], ctx = { ...context("read") }, originalCapabilities = ["text"];
  state.grants = { ...state.grants!, capabilities: originalCapabilities };
  let once = true;
  state.hook = async () => {
    if (!once) return; once = false;
    refs[0]!.digest = "b".repeat(64); ctx.allow_global = false;
    originalCapabilities.push("unrelated");
    // Restore actual host grant semantics using a fresh plain value; caller aliases must not leak in.
    state.grants = { ...state.grants!, capabilities: ["text"] };
  };
  expect((await runtime.snapshot(ctx, refs)).skills[0]!.ref).toEqual(ref);
});
it("requires original grants even without dependencies and never scans unrelated sources", async () => {
  const f = await fixture(), { runtime, state } = attach(f);
  expect((await runtime.snapshot(context("read"), [])).skills).toEqual([]); expect(state.reads).toBe(0);
  state.grants = undefined; await expect(runtime.snapshot(context("read"), [])).rejects.toThrow(/unavailable/); expect(state.reads).toBe(0);
});
it("rejects cross-project requests and global ownership of a project-private dependency", async () => {
  const f = await fixture(), project = { kind: "project", project_id: `project_${"a".repeat(26)}` } as const, { runtime } = attach(f, project);
  const privateRef = await f.create(body("private"), project);
  await expect(runtime.snapshot(context("read", { kind: "project", project_id: `project_${"b".repeat(26)}` }), [privateRef])).rejects.toThrow(/scope/);
  const input = body("global", [privateRef]);
  const result = await f.owner.mutate(f.next(project), { schema_version: 1, action: "create", identity: { id: "global", kind: "skill", scope: globalScope }, fields: { name: "Global", summary: "Invalid private dependency", applicability: { stages: ["script"], tags: [], languages: ["en"], condition: "Editing" } }, body: input, reason: "Must not retain private material" });
  expect(result.status).toBe("error");
});
it("rejects corrupted original attachment bytes through the actual owner source reader", async () => {
  const f = await fixture(), { runtime } = attach(f), input = body("leaf");
  const file = value(await f.files.put({ ...context("save"), allow_global_write: true }, { kind: "skill", id: "leaf", scope: globalScope }, { media_type: "text/plain", bytes: new TextEncoder().encode("Original reference") }));
  input.files = [{ path: "references/facts.txt", encoding: "utf8", ref: file }];
  const ref = await f.create(input);
  const files = await readdir(f.root, { recursive: true });
  let chunk: string | undefined;
  for (const name of files.filter(path => path.endsWith(".json"))) {
    const json = JSON.parse(await readFile(join(f.root, name), "utf8"));
    if (json.manifest_digest === file.manifest_digest && typeof json.data === "string") { chunk = name; break; }
  }
  expect(chunk).toBeDefined();
  const path = join(f.root, chunk!), original = JSON.parse(await readFile(path, "utf8"));
  original.data = Buffer.from("Tampered reference").toString("base64"); await writeFile(path, JSON.stringify(original));
  await expect(runtime.snapshot(context("read"), [ref])).rejects.toThrow();
});

// Adversarial structural ports isolate malformed graphs that immutable owner admissions do not create.
// Bundles still use the real compiler and byte verifier; this is not production source authority.
async function graph(edges: Record<string, string[]>) {
  const refs = Object.fromEntries(Object.keys(edges).map(id => [id, { kind: "skill" as const, id, scope: globalScope, revision: 0, digest: sha(id) }]));
  const sources = new Map<string, SkillEffectiveSource>();
  for (const [id, children] of Object.entries(edges)) {
    const input = body(id, children.map(child => refs[child]!));
    const bundle = await compileSkillBundleV2({ schema_version: 2, manifest: input.manifest, files: [{ path: "SKILL.md", media_type: "text/markdown", encoding: "utf8", content: input.markdown }] }, { digest: async data => sha(data) });
    sources.set(canonicalCreationValue(refs[id]), { ref: refs[id]!, bundle, resource_dependencies: input.resource_dependencies });
  }
  const tools = new ToolRegistry();
  const runtime = new TaskBoundSkillRuntime({ bytesDigest: { digest: async data => sha(data) }, resolveGrants: async () => ({ tools, commands: [], capabilities: ["text"], permissions }), sources: { readEffectiveSource: async (_ctx, ref) => ({ status: "ok", value: sources.get(canonicalCreationValue(ref)) }) } });
  return { refs, sources, runtime };
}
it.each(["cycle", "depth", "nodes"])("rejects %s with explicit finite-closure diagnostics", async fault => {
  const edges: Record<string, string[]> = fault === "cycle" ? { a: ["b"], b: ["a"] } : {};
  if (fault === "depth") for (let i = 0; i < 33; i++) edges[`n${i}`] = i === 32 ? [] : [`n${i + 1}`];
  if (fault === "nodes") {
    edges.root = ["left", "right"]; edges.left = []; edges.right = [];
    for (let i = 0; i < 63; i++) { edges.left.push(`l${i}`); edges.right.push(`r${i}`); edges[`l${i}`] = []; edges[`r${i}`] = []; }
  }
  const f = await graph(edges);
  const required = fault === "cycle" ? [f.refs.a!] : fault === "depth" ? [f.refs.n0!] : [f.refs.root!];
  await expect(f.runtime.snapshot(context("read"), required)).rejects.toThrow(fault === "cycle" ? /cycle/ : fault === "depth" ? /32 levels/ : /128 nodes/);
});
it("rejects ambiguous same-id/version sources and mismatched pinned manifest dependencies", async () => {
  const f = await graph({ parent: ["leaf"], leaf: [] });
  const leaf = f.sources.get(canonicalCreationValue(f.refs.leaf))!;
  const other = { ...leaf.ref, revision: 1, digest: "b".repeat(64) };
  f.sources.set(canonicalCreationValue(other), { ...leaf, ref: other });
  await expect(f.runtime.snapshot(context("read"), [leaf.ref, other])).rejects.toThrow(/Ambiguous/);
  const parent = f.sources.get(canonicalCreationValue(f.refs.parent))!;
  f.sources.set(canonicalCreationValue(parent.ref), { ...parent, resource_dependencies: [] });
  await expect(f.runtime.snapshot(context("read"), [parent.ref])).rejects.toThrow(/exact source pin/);
});
it("reports absent actual commands as bounded validation failure", async () => {
  const f = await graph({ leaf: [] }), source = f.sources.get(canonicalCreationValue(f.refs.leaf))!;
  const input = body("leaf"); input.manifest = { ...input.manifest, dependencies: { skills: [], commands: [{ id: "text.edit", version: "1.0.0" }] } };
  const bundle = await compileSkillBundleV2({ schema_version: 2, manifest: input.manifest, files: [{ path: "SKILL.md", encoding: "utf8", media_type: "text/markdown", content: input.markdown }] }, { digest: async data => sha(data) });
  f.sources.set(canonicalCreationValue(source.ref), { ...source, bundle });
  await expect(f.runtime.snapshot(context("read"), [source.ref])).rejects.toMatchObject({ failure: { code: "validation_failed" } });
});
it("allows exactly 128 nodes and 32 levels but cannot bypass depth through a cached subtree", async () => {
  const wide: Record<string, string[]> = {};
  for (let i = 0; i < 128; i++) wide[`n${i}`] = [];
  const f = await graph(wide); expect((await f.runtime.snapshot(context("read"), Object.values(f.refs))).skills).toHaveLength(128);
  const deep: Record<string, string[]> = {};
  for (let i = 0; i < 33; i++) deep[`n${i}`] = i === 32 ? [] : [`n${i + 1}`];
  const d = await graph(deep); expect((await d.runtime.snapshot(context("read"), [d.refs.n1!])).skills).toHaveLength(32);
  await expect(d.runtime.snapshot(context("read"), [d.refs.n1!, d.refs.n0!])).rejects.toThrow(/32 levels/);
});
it("does not return structural source revoked while original file compilation was awaiting", async () => {
  const f = await fixture(), input = body("leaf");
  const ref = value(await f.files.put({ ...context("save"), allow_global_write: true }, { id: "leaf", kind: "skill", scope: globalScope }, { media_type: "text/plain", bytes: new TextEncoder().encode("Original reference") }));
  input.files = [{ path: "references/facts.txt", encoding: "utf8", ref }]; const original = await f.create(input);
  const read = f.files.readRange.bind(f.files); let once = true;
  f.files.readRange = async (...args) => { const result = await read(...args); if (once) { once = false; await f.disable(original); } return result; };
  expect(value(await f.owner.readEffectiveSource(context("read"), original))).toBeUndefined();
});
it("rejects changed current grants after reading otherwise unchanged original sources", async () => {
  const f = await fixture(), { runtime, state } = attach(f), ref = await f.create(body("leaf"));
  state.hook = async () => { state.grants = { ...state.grants!, capabilities: [] }; };
  await expect(runtime.snapshot(context("read"), [ref])).rejects.toThrow(/grants changed/);
});
it.each(["missing", "trashed"])("refuses %s original source", async fault => {
  const f = await fixture(), { runtime } = attach(f), ref = await f.create(body("leaf"));
  if (fault === "trashed") {
    const identity = { kind: "skill" as const, id: ref.id, scope: ref.scope }, current = value(await f.owner.get(context("read"), identity))!;
    value(await f.owner.mutate(f.next(), { schema_version: 1, action: "trash", identity, expected_revision: ref.revision, expected_state_revision: current.state.state_revision, reason: "Remove original from active use" }));
  }
  await expect(runtime.snapshot(context("read"), [{ ...ref, ...(fault === "missing" ? { id: "absent" } : {}) }])).rejects.toThrow(/effective/);
});
it("checks private containment and exact source identity even for a hostile structural reader", async () => {
  const f = await graph({ parent: ["leaf"], leaf: [] });
  const parent = f.sources.get(canonicalCreationValue(f.refs.parent))!, leaf = f.sources.get(canonicalCreationValue(f.refs.leaf))!;
  const project = { kind: "project", project_id: `project_${"a".repeat(26)}` } as const;
  f.sources.set(canonicalCreationValue(parent.ref), { ...parent, resource_dependencies: [{ ...leaf.ref, scope: project }] });
  await expect(f.runtime.snapshot(context("read", project), [parent.ref])).rejects.toThrow(/private dependency/);
  f.sources.set(canonicalCreationValue(leaf.ref), { ...leaf, ref: { ...leaf.ref, digest: "b".repeat(64) } });
  await expect(f.runtime.snapshot(context("read"), [leaf.ref])).rejects.toThrow(/requested identity/);
});
it("resolves only commands actually present in the original supplied registry inventory", async () => {
  const f = await graph({ leaf: [] }), source = f.sources.get(canonicalCreationValue(f.refs.leaf))!, command = { id: "text.edit", version: "1.0.0" };
  const input = body("leaf"); input.manifest = { ...input.manifest, dependencies: { skills: [], commands: [command] } };
  const bundle = await compileSkillBundleV2({ schema_version: 2, manifest: input.manifest, files: [{ path: "SKILL.md", encoding: "utf8", media_type: "text/markdown", content: input.markdown }] }, { digest: async data => sha(data) });
  f.sources.set(canonicalCreationValue(source.ref), { ...source, bundle });
  const tools = new ToolRegistry();
  const runtime = new TaskBoundSkillRuntime({ bytesDigest: { digest: async data => sha(data) }, resolveGrants: async () => ({ tools, commands: [command], capabilities: ["text"], permissions }), sources: { readEffectiveSource: async (_ctx, ref) => ({ status: "ok", value: f.sources.get(canonicalCreationValue(ref)) }) } });
  expect((await runtime.snapshot(context("read"), [source.ref])).skills[0]!.bundle.bundle_digest).toBe(bundle.bundle_digest);
});
it("does not substitute a same-id/version candidate for its dependency's exact old source", async () => {
  const f = await fixture(); attach(f);
  const original = await f.create(body("root")), dependency = await f.create(body("dependency", [original]));
  const result = await update(f, original, body("root", [dependency]));
  expect(result.completion_receipt?.result).toMatchObject({ validation: "failed", enabled: true });
  expect(value(await f.owner.readEffectiveSource(context("read"), original))?.ref).toEqual(original);
});
it("preserves a legal different-version closure across original global and project sources", async () => {
  const f = await fixture(), originalGlobal = await f.create(body("root"));
  const project = { kind: "project", project_id: `project_${"a".repeat(26)}` } as const;
  attach(f, project);
  const dependency = await f.create(body("dependency", [originalGlobal]), project);
  const input = body("root", [dependency]); input.manifest = { ...input.manifest, version: "2.0.0" };
  const current = await f.create(input, project);
  const loaded = value(await f.owner.loadEffective(context("load", project), { id: "root", kind: "skill", scope: project }));
  expect(loaded?.ref).toEqual(current); expect(loaded?.bundle.manifest.version).toBe("2.0.0");
});
it("rejects an indirect old revision of the same owner that candidate activation would invalidate", async () => {
  const f = await fixture(); attach(f);
  const original = await f.create(body("root")), dependency = await f.create(body("dependency", [original]));
  const input = body("root", [dependency]); input.manifest = { ...input.manifest, version: "2.0.0" };
  const result = await update(f, original, input);
  expect(result.completion_receipt?.result).toMatchObject({ validation: "failed", enabled: true });
  expect(value(await f.owner.readEffectiveSource(context("read"), original))?.ref).toEqual(original);
});
it("rejects same-id/version candidate ambiguity across global and project owners", async () => {
  const f = await fixture(), original = await f.create(body("root"));
  const project = { kind: "project", project_id: `project_${"a".repeat(26)}` } as const; attach(f, project);
  const dependency = await f.create(body("dependency", [original]), project);
  const candidate = await f.create(body("root", [dependency]), project, "failed");
  expect(value(await f.owner.readEffectiveSource(context("read", project), candidate))).toBeUndefined();
  expect(value(await f.owner.readEffectiveSource(context("read", project), original))?.ref).toEqual(original);
});

it("reports obsolete effect owners and lossy flat permission projections precisely",()=>{
 const method=body("effect-owner-diagnostics").manifest;
 const effects={schema_version:1 as const,research:{network:{kind:"public_only" as const},actions:["web.search" as const]}};
 const legacy={...method,capabilities:["configuration.library"],dependencies:{commands:[{id:"library.knowledge.list",version:"1.0.0"}],skills:[]},effect_requirements:effects};
 expect(()=>requireSkillRuntimeGrants(legacy,{capabilities:["text"],permissions,commands:[{id:"library.knowledge.list",version:"1.0.0"}]})).toThrow("unsupported_owner");
 const finite={...method,permissions:{...permissions,network_hosts:["news.example"]},effect_requirements:effects};
 expect(()=>requireSkillRuntimeGrants(finite,{capabilities:["text"],permissions,commands:[{id:"web.search",version:"1.0.0"}],effect_availability:{schema_version:1,research:{policy_digest:"a".repeat(64),network_policy:"public_only",allowed_actions:["web.search"]}}})).toThrow("unsupported_permission_projection");
});

import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { CreationSessionService, canonicalCreationValue, ResourceOwnerError, unwrapResource, type ResourceMutationContext } from "@onepix/application";
import { creationInitializationSchema, creationJournalEventSchema } from "@onepix/agent-contracts";
import { taskSessionSchema, type ResourceScope } from "@onepix/domain";
import * as library from "@onepix/library-management";
import * as persistence from "../src/index.js";
import { creationFixture } from "../../application/test/creation-fixture.js";
import { catalogFixture } from "../../agent-contracts/test/creation-catalog-fixture.js";
import { withDirectoryGuard } from "../src/atomic-json.js";
import { recordFileName, writeAgentRecord } from "../src/agent-record-file.js";
import { NativeSourceClient } from "../../node-engine/src/internal/native-fs-guard/source-client.js";
import { testRecordLeaseResolver } from "../../../tests/support/configure-record-lease.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const sessionId = `task_session_${"a".repeat(26)}`, taskId = `task_${"e".repeat(26)}`;
const time = "2026-09-10T00:00:00.000Z", globalScope = { kind: "global" } as const;
const projectScope = { kind: "project", project_id: `project_${"p".repeat(26)}` } as const;
const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
const signal = () => new AbortController().signal;

async function setup(scope: ResourceScope = globalScope) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "skill-task-owner-"))); roots.push(root);
  const tasksRoot = join(root, "tasks"), projects = new persistence.FsProjectRepository(join(root, "projects"));
  const projectRoot = join(root, "project-source");
  if (scope.kind === "project") {
    await mkdir(projectRoot);
    await projects.create({ schema_version: 1, project_id: scope.project_id, root_path: projectRoot, display_name: "Source project", created_at: time, updated_at: time });
  }
  const metadata = new persistence.FileTaskSessionStore(root);
  const sessions = new CreationSessionService({ store: new persistence.FileCreationSessionStore(root), clock: { now: () => new Date(time) } });
  const state = await sessions.create({ task_session_id: sessionId, scope: scope.kind, ...(scope.kind === "project" ? { project_id: scope.project_id } : {}), document: creationFixture(), execution_policy: { schema_version: 1, mode: "interactive" }, resource_catalog_revision: 0 });
  await metadata.save(taskSessionSchema.parse({ schema_version: 1, task_session_id: sessionId, kind: "agent", phase: "draft", revision: 0, created_at: time, updated_at: time, display_title: "Creator", output_policy: "global", ...(scope.kind === "project" ? { project_id: scope.project_id } : {}), agent_session_ids: [], run_task_ids: [] }), null);
  const initializations = new persistence.FileCreationInitializationStore(root);
  const originalInput = { operation_id: "initialize", task_session_id: sessionId, scope: scope.kind, ...(scope.kind === "project" ? { project_id: scope.project_id } : {}), kind: "agent", display_title: "Creator", output_policy: "global", document: state.document, execution_policy: state.session.execution_policy, resource_catalog_revision: 0, resources: [], models: [], budget: { max_calls: 2, max_cost_microunits: 0 }, local_tool_policy: { schema_version: 1, resource_mutations: [{ id: "resources.skill.mutate", version: "1.0.0" }], max_tool_calls: 1, max_time_ms: 60_000 } };
  const initialization = await initializations.save(creationInitializationSchema.parse({ ...originalInput, schema_version: 1, identity_digest: hash(originalInput), created_at: time }));
  const request = {
    schema_version: 1, operation_id: "resource_operation_evaluate", resource_ref: { kind: "skill", id: "skill.test", scope: globalScope, revision: 1, digest: "a".repeat(64) }, bundle_digest: "b".repeat(64), examples_digest: "c".repeat(64), policy_digest: "d".repeat(64), scope, authorization_digest: initialization.identity_digest,
    parent: { task_session_id: sessionId, continuation_id: "continuation:1", action_event_id: "event:3", action_operation_id: "action:1" },
  } satisfies library.SkillEvaluationTaskRequest;
  const context: ResourceMutationContext = { actor: "agent", task_scope: scope, allow_global: true, operation_id: request.operation_id, timestamp: time };
  const journal = new persistence.FileCreationJournalStore(root);
  const payloads = [
    { type: "continuation.start", continuation_id: request.parent.continuation_id, model_call_limit: 2, tool_call_limit: 1 },
    { type: "model.request", continuation_id: request.parent.continuation_id, resource_catalog: catalogFixture(), applied_resources: [] },
    { type: "model.decision", continuation_id: request.parent.continuation_id, request_event_id: "event:1", decision: { schema_version: 1, type: "command", assistant_message: "Evaluate exact Skill", tool: { id: "resources.skill.mutate", version: "1.0.0" }, input: { request, context } } },
    { type: "action.intent", continuation_id: request.parent.continuation_id, decision_event_id: "event:2", operation_id: request.parent.action_operation_id },
  ];
  for (const [sequence, payload] of payloads.entries()) await journal.append(creationJournalEventSchema.parse({ schema_version: 1, task_session_id: sessionId, event_id: `event:${sequence}`, sequence, timestamp: time, document_revision: 0, stage: "brief", payload }), sequence === 0 ? null : sequence);
  // This storage-test verifier reads actual original host initialization, session and action records.
  // It grants no model calls; production registration still needs its real factory authority closure.
  const parent: library.SkillEvaluationTaskParentVerifier = { async verify(ctx, req, active) {
    active.throwIfAborted();
    if ("kind" in req.parent) throw new ResourceOwnerError("scope_denied", "Creator verifier cannot adopt a settings parent");
    const creatorParent = req.parent;
    const original = await initializations.get(creatorParent.task_session_id), meta = await metadata.get(creatorParent.task_session_id), current = await sessions.get(creatorParent.task_session_id);
    const history = await journal.page(creatorParent.task_session_id), head = await journal.readHead(creatorParent.task_session_id);
    const action = history.items.find(event => event.event_id === creatorParent.action_event_id);
    const decision = history.items.find(event => event.event_id === "event:2");
    if (!same(original, initialization) || !meta || !current || meta.task_session_id !== sessionId || current.session.task_session_id !== sessionId || meta.project_id !== state.session.project_id || current.session.scope !== state.session.scope || current.session.project_id !== state.session.project_id || !original?.local_tool_policy?.resource_mutations.some(command => command.id === "resources.skill.mutate") || req.authorization_digest !== original.identity_digest || head?.continuation?.status !== "active" || head.continuation.continuation_id !== creatorParent.continuation_id || action?.payload.type !== "action.intent" || action.payload.operation_id !== creatorParent.action_operation_id || action.payload.continuation_id !== creatorParent.continuation_id || decision?.payload.type !== "model.decision" || decision.payload.decision.type !== "command" || !same(decision.payload.decision.input, { request: req, context: ctx })) throw new ResourceOwnerError("scope_denied", "Original creator owner differs");
    active.throwIfAborted();
  } };
  const options = { root, tasksRoot, projects, parent, ids: { nextTaskId: () => taskId } };
  return { root, tasksRoot, projectRoot, options, context, request, metadata, sessions, journal, tasks: new persistence.FsTaskStore(tasksRoot), workspaces: new persistence.FsTaskWorkspaceStore(tasksRoot), resources: new persistence.TaskResourceStore(tasksRoot) };
}
async function tree(root: string) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
  return Object.fromEntries(await Promise.all(entries.filter(entry => entry.isFile()).map(async entry => { const path = join(entry.parentPath, entry.name); return [path, (await readFile(path)).toString("hex")]; })));
}

it.each([globalScope, projectScope])("creates a real %j auxiliary task before JSON evidence; shared Skill does not change parent scope", async scope => {
  const f = await setup(scope);
  expect(persistence.FileSkillEvaluationTaskOwner).toBeDefined();
  await expect(f.resources.putJson(taskId, { evidence: "original" })).rejects.toThrow();
  const owner: library.SkillEvaluationTaskOwner = new persistence.FileSkillEvaluationTaskOwner(f.options);
  const admission = unwrapResource(await owner.ensure(f.context, f.request, signal()));
  expect(admission.task_id).toBe(taskId);
  expect(await f.workspaces.load(taskId)).toMatchObject({ task_id: taskId, output_policy: scope.kind, ...(scope.kind === "project" ? { project_id: scope.project_id } : {}) });
  expect(await f.tasks.loadMetadata(taskId)).toMatchObject({ status: "pending", input: { kind: "skill-evaluation", admission } });
  expect(await f.tasks.loadRun(taskId)).toBeUndefined();
  const ref = await f.resources.putJson(admission.task_id, { evidence: "original" });
  expect(JSON.parse(new TextDecoder().decode((await f.resources.resolve(ref, signal())).bytes))).toEqual({ evidence: "original" });
  expect(unwrapResource(await owner.ensure(f.context, f.request, signal()))).toEqual(admission);
  const { parent: _parent, ...binding } = admission.request;
  expect(persistence.skillEvaluationBindingSchema.parse({ ...binding, task_id: admission.task_id })).toMatchObject({ task_id: taskId, scope });
});

it("recovers the same admitted real ID after interruption without replacing original input", async () => {
  const f = await setup();
  const interrupted = new persistence.FileSkillEvaluationTaskOwner({ ...f.options, hooks: { afterAdmission: async () => { throw Error("interrupted"); } } });
  expect(await interrupted.ensure(f.context, f.request, signal())).toMatchObject({ status: "error", error: { code: "recovery_required" } });
  expect(await f.workspaces.load(taskId)).toBeUndefined();
  const owner = new persistence.FileSkillEvaluationTaskOwner({ ...f.options, ids: { nextTaskId: () => { throw Error("No new ID during recovery"); } } });
  expect(unwrapResource(await owner.ensure(f.context, f.request, signal())).task_id).toBe(taskId);
});

it("refuses all rebound parent/source/policy/context fields and preserves admitted bytes", async () => {
  const f = await setup(), owner = new persistence.FileSkillEvaluationTaskOwner(f.options);
  unwrapResource(await owner.ensure(f.context, f.request, signal()));
  const before = await tree(f.tasksRoot);
  const requests = [
    ...(["task_session_id", "continuation_id", "conversation_id", "action_event_id", "action_operation_id"] as const).map(field => ({ ...f.request, parent: { ...f.request.parent, [field]: field === "task_session_id" ? `task_session_${"z".repeat(26)}` : "different" } })),
    ...(["bundle_digest", "examples_digest", "policy_digest", "authorization_digest"] as const).map(field => ({ ...f.request, [field]: "f".repeat(64) })),
    { ...f.request, resource_ref: { ...f.request.resource_ref, revision: 2 } },
    { ...f.request, operation_id: "resource_operation_other" }, { ...f.request, scope: projectScope },
  ];
  for (const req of requests) expect(await owner.ensure(f.context, req, signal())).toMatchObject({ status: "error" });
  for (const ctx of [{ ...f.context, actor: "user" as const }, { ...f.context, timestamp: "2026-09-11T00:00:00.000Z" }, { ...f.context, task_scope: projectScope }]) expect(await owner.ensure(ctx, f.request, signal())).toMatchObject({ status: "error" });
  expect(await tree(f.tasksRoot)).toEqual(before);
  await f.metadata.remove(sessionId, 0);
  expect(await owner.ensure(f.context, f.request, signal())).toMatchObject({ status: "error" });
  expect(await tree(f.tasksRoot)).toEqual(before);
});

it("snapshots caller input before asynchronous parent verification and rechecks after admission", async () => {
  const f = await setup();
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
  const owner = new persistence.FileSkillEvaluationTaskOwner({ ...f.options, parent: { async verify(ctx, req, active) { entered(); await gate; await f.options.parent.verify(ctx, req, active); } } });
  const input = structuredClone(f.request), pending = owner.ensure(f.context, input, signal());
  await started; input.bundle_digest = "f".repeat(64); release();
  expect(unwrapResource(await pending).request.bundle_digest).toBe(f.request.bundle_digest);
  const second = await setup();
  const revoked = new persistence.FileSkillEvaluationTaskOwner({ ...second.options, hooks: { afterAdmission: async () => { await second.metadata.remove(sessionId, 0); } } });
  expect(await revoked.ensure(second.context, second.request, signal())).toMatchObject({ status: "error" });
  expect(await second.workspaces.load(taskId)).toBeUndefined();
});

it("requires a parent verifier and rejects Agent/session IDs before ownership publication", async () => {
  const f = await setup();
  expect(() => new persistence.FileSkillEvaluationTaskOwner({ ...f.options, parent: undefined } as unknown as persistence.FileSkillEvaluationTaskOwnerOptions)).toThrow(/parent/i);
  for (const id of [`agtask_${"a".repeat(32)}`, sessionId]) {
    const owner = new persistence.FileSkillEvaluationTaskOwner({ ...f.options, ids: { nextTaskId: () => id } });
    expect(await owner.ensure(f.context, f.request, signal())).toMatchObject({ status: "error" });
  }
  expect(await tree(f.tasksRoot)).toEqual({});
});

it("honors cancellation before and during real parent validation without task publication", async () => {
  const f = await setup();
  for (const during of [false, true]) {
    const controller = new AbortController();
    const owner = new persistence.FileSkillEvaluationTaskOwner({ ...f.options, parent: { async verify(ctx, req, active) { await f.options.parent.verify(ctx, req, active); controller.abort(); } } });
    if (!during) controller.abort();
    expect(await owner.ensure(f.context, f.request, controller.signal)).toMatchObject({ status: "error" });
    expect(await tree(f.tasksRoot)).toEqual({});
  }
});

it("preserves collided user source tasks and refuses changed claims/workspaces/metadata or pipeline runs", async () => {
  const f = await setup(), owner = new persistence.FileSkillEvaluationTaskOwner(f.options);
  await f.tasks.saveMetadata(taskId, { task_id: taskId, status: "pending", created_at: time, input: { source: "user's original" } });
  const before = await tree(f.tasksRoot);
  expect(await owner.ensure(f.context, f.request, signal())).toMatchObject({ status: "error", error: { code: "revision_conflict" } });
  expect(await tree(f.tasksRoot)).toEqual(before);
  expect(await f.workspaces.load(taskId)).toBeUndefined();
  const own = await setup(), owned = new persistence.FileSkillEvaluationTaskOwner(own.options);
  const admission = unwrapResource(await owned.ensure(own.context, own.request, signal()));
  for (const [file, alter] of [
    ["skill-evaluation-owner.json", (value: Record<string, unknown>) => ({ ...value, task_id: `task_${"z".repeat(26)}` })],
    ["workspace.json", (value: Record<string, unknown>) => ({ ...value, created_at: "2026-09-11T00:00:00.000Z" })],
    ["metadata.json", (value: Record<string, unknown>) => ({ ...value, input: { foreign: true } })],
  ] as const) {
    const path = join(own.tasksRoot, taskId, file), original = await readFile(path);
    await writeFile(path, JSON.stringify(alter(JSON.parse(original.toString()) as Record<string, unknown>)));
    const changed = await tree(own.tasksRoot);
    expect(await owned.ensure(own.context, own.request, signal())).toMatchObject({ status: "error" });
    expect(await tree(own.tasksRoot)).toEqual(changed);
    await writeFile(path, original);
  }
  await own.tasks.saveRun({ schema_version: 1, task_id: admission.task_id, pipeline_id: "user.pipeline", pipeline_version: "1.0.0", status: "pending", provider_invocation_scope: "direct", created_at: time, updated_at: time });
  expect(await owned.ensure(own.context, own.request, signal())).toMatchObject({ status: "error", error: { code: "revision_conflict" } });
});

it("refuses missing or symlinked original project roots without changing source files", async () => {
  const f = await setup(projectScope), owner = new persistence.FileSkillEvaluationTaskOwner(f.options);
  await rm(f.projectRoot, { recursive: true });
  expect(await owner.ensure(f.context, f.request, signal())).toMatchObject({ status: "error" });
  const outside = join(f.root, "outside"); await mkdir(outside); await writeFile(join(outside, "source.txt"), "preserve");
  await symlink(outside, f.projectRoot);
  expect(await owner.ensure(f.context, f.request, signal())).toMatchObject({ status: "error" });
  expect(await readFile(join(outside, "source.txt"), "utf8")).toBe("preserve");
  expect(await tree(f.tasksRoot)).toEqual({});
});

it("keeps one evaluation-operation namespace across independently valid parents", async () => {
  const first = await setup(), second = await setup(projectScope);
  unwrapResource(await new persistence.FileSkillEvaluationTaskOwner(first.options).ensure(first.context, first.request, signal()));
  const before = await tree(first.tasksRoot);
  const other = new persistence.FileSkillEvaluationTaskOwner({ ...second.options, root: first.root, tasksRoot: first.tasksRoot });
  expect(await other.ensure(second.context, second.request, signal())).toMatchObject({ status: "error", error: { code: "operation_conflict" } });
  expect(await tree(first.tasksRoot)).toEqual(before);
});

it("preserves quarantined original admission and never allocates another task", async () => {
  const f = await setup(), owner = new persistence.FileSkillEvaluationTaskOwner(f.options);
  unwrapResource(await owner.ensure(f.context, f.request, signal()));
  const before = await tree(f.tasksRoot);
  await writeFile(join(f.root, "skill-evaluation-task-operations-v1", recordFileName(f.request.operation_id)), "{broken");
  for (let attempt = 0; attempt < 2; attempt++) expect(await owner.ensure(f.context, f.request, signal())).toMatchObject({ status: "error" });
  expect(await tree(f.tasksRoot)).toEqual(before);
});

it("pins the original project directory before the admission hook and refuses relocation before claim", async () => {
  const f = await setup(projectScope), replacement = join(f.root, "replacement");
  await mkdir(replacement); await writeFile(join(f.projectRoot, "source.txt"), "original source");
  const owner = new persistence.FileSkillEvaluationTaskOwner({ ...f.options, hooks: { afterAdmission: async () => {
    const project = (await f.options.projects.get(projectScope.project_id))!;
    await f.options.projects.relocate(projectScope.project_id, replacement, project.revision, time, await new NativeSourceClient(testRecordLeaseResolver).root(replacement));
  } } });
  expect(await owner.ensure(f.context, f.request, signal())).toMatchObject({ status: "error", error: { code: "scope_denied" } });
  expect(await f.workspaces.load(taskId)).toBeUndefined();
  expect(await tree(f.tasksRoot)).toEqual({});
  expect(await readFile(join(f.projectRoot, "source.txt"), "utf8")).toBe("original source");
});

it("reuses the persisted project pin after interrupted admission and refuses a newly registered root", async () => {
  const f = await setup(projectScope), replacement = join(f.root, "replacement"); await mkdir(replacement);
  const interrupted = new persistence.FileSkillEvaluationTaskOwner({ ...f.options, hooks: { afterAdmission: async () => { throw Error("interrupted"); } } });
  expect(await interrupted.ensure(f.context, f.request, signal())).toMatchObject({ status: "error" });
  const admissionPath = join(f.root, "skill-evaluation-task-operations-v1", recordFileName(f.request.operation_id));
  const before = await readFile(admissionPath);
  const project = (await f.options.projects.get(projectScope.project_id))!;
  await f.options.projects.relocate(projectScope.project_id, replacement, project.revision, time, await new NativeSourceClient(testRecordLeaseResolver).root(replacement));
  const recovered = new persistence.FileSkillEvaluationTaskOwner({ ...f.options, ids: { nextTaskId: () => { throw Error("Never replace original ID"); } } });
  expect(await recovered.ensure(f.context, f.request, signal())).toMatchObject({ status: "error", error: { code: "scope_denied" } });
  expect(await readFile(admissionPath)).toEqual(before);
  expect(await tree(f.tasksRoot)).toEqual({});
});

it("keeps stable project replay but refuses a replacement directory at the same canonical path", async () => {
  const f = await setup(projectScope), owner = new persistence.FileSkillEvaluationTaskOwner(f.options);
  await writeFile(join(f.projectRoot, "source.txt"), "preserve original source");
  const original = unwrapResource(await owner.ensure(f.context, f.request, signal()));
  const before = await tree(f.tasksRoot);
  expect(unwrapResource(await new persistence.FileSkillEvaluationTaskOwner(f.options).ensure(f.context, f.request, signal()))).toEqual(original);
  expect(await tree(f.tasksRoot)).toEqual(before);
  const preserved = join(f.root, "preserved-original"); await rename(f.projectRoot, preserved); await mkdir(f.projectRoot);
  expect(await new persistence.FileSkillEvaluationTaskOwner(f.options).ensure(f.context, f.request, signal())).toMatchObject({ status: "error", error: { code: "scope_denied" } });
  expect(await tree(f.tasksRoot)).toEqual(before);
  expect(await readFile(join(preserved, "source.txt"), "utf8")).toBe("preserve original source");
});

it("binds the task claim to the same private project pin without exposing local identity in public admission", async () => {
  const f = await setup(projectScope), owner = new persistence.FileSkillEvaluationTaskOwner(f.options);
  const admission = unwrapResource(await owner.ensure(f.context, f.request, signal()));
  expect(library.skillEvaluationTaskAdmissionSchema.parse(admission)).toEqual(admission);
  expect(admission).not.toHaveProperty("project_root");
  const claimBefore = await tree(f.tasksRoot);
  const replacement = join(f.root, "replacement"); await mkdir(replacement);
  const original = (await f.options.projects.get(projectScope.project_id))!;
  const relocated = await f.options.projects.relocate(projectScope.project_id, replacement, original.revision, time, await new NativeSourceClient(testRecordLeaseResolver).root(replacement));
  const replacementIdentity = await withDirectoryGuard(relocated.root_path, async guard => { await guard.assertStable(); return guard.identityToken(); });
  // Simulate a coherently rewritten operation record: the existing task claim must still refuse it.
  await writeAgentRecord(f.root, "skill-evaluation-task-operations-v1", f.request.operation_id, { admission, project_root: replacementIdentity });
  expect(await owner.ensure(f.context, f.request, signal())).toMatchObject({ status: "error", error: { code: "revision_conflict" } });
  expect(await tree(f.tasksRoot)).toEqual(claimBefore);
});

it.each([globalScope, projectScope])("readonly verify returns the original %j owner without changing files", async scope => {
  const f = await setup(scope), owner = new persistence.FileSkillEvaluationTaskOwner(f.options);
  const admission = unwrapResource(await owner.ensure(f.context, f.request, signal()));
  const before = await tree(f.root);
  const readonly = new persistence.FileSkillEvaluationTaskOwner({ ...f.options, ids: { nextTaskId() { throw Error("No readonly allocation"); } }, hooks: { afterAdmission: async () => { throw Error("No readonly repair hook"); } } });
  expect(unwrapResource(await readonly.verify(f.context, f.request, taskId, signal()))).toEqual(admission);
  expect(await tree(f.root)).toEqual(before);
});

it("readonly verify refuses absent and incomplete ownership without creating directories or repairing files", async () => {
  const f = await setup(), owner = new persistence.FileSkillEvaluationTaskOwner(f.options);
  const entries = await readdir(f.root, { recursive: true });
  expect(await owner.verify(f.context, f.request, taskId, signal())).toMatchObject({ status: "error" });
  expect(await readdir(f.root, { recursive: true })).toEqual(entries);
  const interrupted = new persistence.FileSkillEvaluationTaskOwner({ ...f.options, hooks: { afterAdmission: async () => { throw Error("Interrupted admission"); } } });
  expect(await interrupted.ensure(f.context, f.request, signal())).toMatchObject({ status: "error" });
  const partial = await tree(f.root), partialEntries = await readdir(f.root, { recursive: true });
  expect(await owner.verify(f.context, f.request, taskId, signal())).toMatchObject({ status: "error" });
  expect(await tree(f.root)).toEqual(partial); expect(await readdir(f.root, { recursive: true })).toEqual(partialEntries);
  unwrapResource(await owner.ensure(f.context, f.request, signal()));
  for (const name of ["workspace.json", "metadata.json", "skill-evaluation-owner.json"]) {
    const path = join(f.tasksRoot, taskId, name), bytes = await readFile(path);
    await rm(path); const before = await tree(f.root);
    expect(await owner.verify(f.context, f.request, taskId, signal())).toMatchObject({ status: "error" });
    expect(await tree(f.root)).toEqual(before); await writeFile(path, bytes);
  }
});

it("readonly verify rejects another task, rebound request/context, changed records and pipeline runs", async () => {
  const f = await setup(), owner = new persistence.FileSkillEvaluationTaskOwner(f.options);
  const admission = unwrapResource(await owner.ensure(f.context, f.request, signal()));
  const before = await tree(f.root);
  for (const id of [`task_${"z".repeat(26)}`, sessionId, `agtask_${"a".repeat(32)}`]) expect(await owner.verify(f.context, f.request, id, signal())).toMatchObject({ status: "error" });
  expect(await owner.verify(f.context, { ...f.request, bundle_digest: "f".repeat(64) }, taskId, signal())).toMatchObject({ status: "error" });
  expect(await owner.verify({ ...f.context, timestamp: "2026-09-11T00:00:00.000Z" }, f.request, taskId, signal())).toMatchObject({ status: "error" });
  expect(await tree(f.root)).toEqual(before);
  for (const [name, change] of [
    ["workspace.json", (v: Record<string, unknown>) => ({ ...v, created_at: "2026-09-11T00:00:00.000Z" })],
    ["metadata.json", (v: Record<string, unknown>) => ({ ...v, input: { foreign: true } })],
    ["skill-evaluation-owner.json", (v: Record<string, unknown>) => ({ ...v, admission: { ...admission, created_at: "2026-09-11T00:00:00.000Z" } })],
  ] as const) {
    const path = join(f.tasksRoot, taskId, name), bytes = await readFile(path);
    await writeFile(path, JSON.stringify(change(JSON.parse(bytes.toString())))); const changed = await tree(f.root);
    expect(await owner.verify(f.context, f.request, taskId, signal())).toMatchObject({ status: "error" });
    expect(await tree(f.root)).toEqual(changed); await writeFile(path, bytes);
  }
  await f.tasks.saveRun({ schema_version: 1, task_id: taskId, pipeline_id: "foreign", pipeline_version: "1.0.0", status: "pending", provider_invocation_scope: "direct", created_at: time, updated_at: time });
  const withRun = await tree(f.root);
  expect(await owner.verify(f.context, f.request, taskId, signal())).toMatchObject({ status: "error" });
  expect(await tree(f.root)).toEqual(withRun);
});

it("readonly verify preserves corrupt and quarantined admission bytes and rejects project relocation", async () => {
  const f = await setup(projectScope), owner = new persistence.FileSkillEvaluationTaskOwner(f.options);
  unwrapResource(await owner.ensure(f.context, f.request, signal()));
  const path = join(f.root, "skill-evaluation-task-operations-v1", recordFileName(f.request.operation_id));
  const bytes = await readFile(path); await writeFile(path, "{original corruption");
  const corrupt = await tree(f.root);
  for (let i = 0; i < 2; i++) expect(await owner.verify(f.context, f.request, taskId, signal())).toMatchObject({ status: "error" });
  expect(await tree(f.root)).toEqual(corrupt);
  await rename(path, path + ".original.bad"); const quarantined = await tree(f.root);
  expect(await owner.verify(f.context, f.request, taskId, signal())).toMatchObject({ status: "error" });
  expect(await tree(f.root)).toEqual(quarantined);
  await rm(path + ".original.bad"); await writeFile(path, bytes);
  const replacement = join(f.root, "replacement"); await mkdir(replacement);
  const project = (await f.options.projects.get(projectScope.project_id))!;
  await f.options.projects.relocate(projectScope.project_id, replacement, project.revision, time, await new NativeSourceClient(testRecordLeaseResolver).root(replacement));
  const relocated = await tree(f.root);
  expect(await owner.verify(f.context, f.request, taskId, signal())).toMatchObject({ status: "error" });
  expect(await tree(f.root)).toEqual(relocated);
});

it("readonly verify snapshots inputs and refuses cancellation or a revoked original parent", async () => {
  const f = await setup(), owner = new persistence.FileSkillEvaluationTaskOwner(f.options);
  unwrapResource(await owner.ensure(f.context, f.request, signal()));
  let enter!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { enter = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
  const readonly = new persistence.FileSkillEvaluationTaskOwner({ ...f.options, parent: { async verify(ctx, req, active) { enter(); await gate; await f.options.parent.verify(ctx, req, active); } } });
  const raw = structuredClone(f.request), pending = readonly.verify(f.context, raw, taskId, signal());
  await started; raw.bundle_digest = "f".repeat(64); release();
  expect(unwrapResource(await pending).request.bundle_digest).toBe(f.request.bundle_digest);
  const cancelled = new AbortController(); cancelled.abort(); const before = await tree(f.root);
  expect(await owner.verify(f.context, f.request, taskId, cancelled.signal)).toMatchObject({ status: "error" });
  expect(await tree(f.root)).toEqual(before);
  let count = 0;
  const revoked = new persistence.FileSkillEvaluationTaskOwner({ ...f.options, parent: { async verify(ctx, req, active) { if (++count === 2) await f.metadata.remove(sessionId, 0); await f.options.parent.verify(ctx, req, active); } } });
  const taskBytes = await tree(f.tasksRoot);
  expect(await revoked.verify(f.context, f.request, taskId, signal())).toMatchObject({ status: "error" });
  expect(await tree(f.tasksRoot)).toEqual(taskBytes);
});

it("quarantines a corrupt creator session during the actual parent verifier under the owner guard", async () => {
  const f = await setup();
  const file = join(f.root, "creation-sessions-v1", recordFileName(sessionId));
  let validations = 0;
  const owner = new persistence.FileSkillEvaluationTaskOwner({ ...f.options, parent: {
    async verify(context, request, active) {
      if (++validations === 2) await writeFile(file, "preserved-corrupt-session");
      await f.options.parent.verify(context, request, active);
    },
  } });
  expect(await owner.ensure(f.context, f.request, signal())).toMatchObject({ status: "error" });
  expect(validations).toBe(2);
  const entries = await readdir(join(f.root, "creation-sessions-v1"));
  const isolated = entries.find(name => name.startsWith(recordFileName(sessionId)) && name.endsWith(".bad"));
  expect(isolated).toBeDefined();
  expect(await readFile(join(f.root, "creation-sessions-v1", isolated!), "utf8")).toBe("preserved-corrupt-session");
  expect(await f.workspaces.load(taskId)).toBeUndefined();
});

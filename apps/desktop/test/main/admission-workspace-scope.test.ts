import { createHash } from "node:crypto";
import { mkdtemp, realpath, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { canonicalCreationValue, creationStateSchema, type CreationStateV2 } from "@onepix/application";
import { creationAdmissionAuthorization, creationAdmissionSchema, creationInitializationSchema, defaultCreationLocalToolPolicy, workspacePathAllows } from "@onepix/agent-contracts";
import { FileCreationAdmissionStore, FileCreationInitializationStore, FileCreationSessionStore, FileTaskSessionStore, FileWorkspaceOwnerStore, FsTaskStore, FsTaskWorkspaceStore, TaskResourceStore } from "@onepix/persistence";
import { creationFixture } from "../../../../packages/application/test/creation-fixture.js";
import { WorkspaceAuthority } from "../../src/main/workspace-authority.js";
import { verifyCreationSourceTask } from "../../src/utility/task-session/creation-source-adoption.js";
import { WorkspacePublicationOwnerResolver } from "../../src/utility/task-session/workspace-publication-owner.js";

const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const time = "2026-11-03T00:00:00.000Z", sessionId = `task_session_${"a".repeat(26)}`, projectId = `project_${"p".repeat(26)}`, taskId = "task_original_source";
const scope = { kind: "project" as const, project_id: projectId }, signal = new AbortController().signal;
afterEach(() => vi.restoreAllMocks());

async function fixture(source: "admission" | "initialization" = "admission", outputPolicy: "global" | "project" = "global", createOwner = true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "admission-workspace-scope-"))), tasksRoot = join(root, "tasks");
  const tasks = new FsTaskStore(tasksRoot), workspaces = new FsTaskWorkspaceStore(tasksRoot), metadata = new FileTaskSessionStore(root), owners = new FileWorkspaceOwnerStore(root);
  const admissions = new FileCreationAdmissionStore(root), sessions = new FileCreationSessionStore(root), document = creationFixture();
  const request = { schema_version: 1 as const, pipeline_id: "test", pipeline_version: "1.0.0", input: {} };
  const input = { operation_id: "original_admission", task_id: taskId, task_session_id: sessionId, scope: "project" as const, project_id: projectId, input_revision: 0, document, resource_catalog_revision: 0, request, resources: [], models: [], budget: { max_calls: 1, max_cost_microunits: 0 }, estimated_cost: { kind: "known" as const, microunits: 0 }, local_tool_policy: defaultCreationLocalToolPolicy };
  const admission = creationAdmissionSchema.parse({ ...input, schema_version: 2, source: { kind: "direct" }, identity_digest: hash({ kind: "direct", ...input }), input_digest: hash(request), admitted_at: time, intent_journal_revision: null });
  const initializationInput = { operation_id: "source_initialization", task_session_id: sessionId, kind: "agent", scope: "project", project_id: projectId, display_title: "Project source", output_policy: outputPolicy, document, execution_policy: { schema_version: 1, mode: "interactive" }, resource_catalog_revision: 0, resources: [], models: [], budget: input.budget, local_tool_policy: defaultCreationLocalToolPolicy };
  const initialization = creationInitializationSchema.parse({ ...initializationInput, schema_version: 2, identity_digest: hash(initializationInput), created_at: time });
  const original = source === "admission" ? admission : initialization;
  if (source === "admission") await admissions.save(admission);
  else await new FileCreationInitializationStore(root).save(initialization);
  const operation = (value: typeof admission): CreationStateV2["operations"][number] => ({ id: value.operation_id, stage: "brief", document_revision: 0, input_revision: 0, input_digest: value.input_digest, capability: "test", resource_versions: document.resource_bindings, estimated_cost: input.estimated_cost, provider_id: "desktop_pipeline", authorization: creationAdmissionAuthorization(value), status: "running", outcome: { status: "running" }, created_at: time, updated_at: time, dispatched_at: time });
  const state = creationStateSchema.parse({ schema_version: 2, revision: 0, document, undo_stack: [], redo_stack: [], receipts: [], session: { task_session_id: sessionId, scope: "project", project_id: projectId, execution_policy: { schema_version: 1, mode: "interactive" }, current_stage: "brief", phase: "working", confirmations: [], resource_catalog_revision: 0, created_at: time, updated_at: time }, operations: source === "admission" ? [operation(admission)] : [] });
  await sessions.save(state, null);
  await metadata.save({ schema_version: 1, task_session_id: sessionId, kind: "agent", phase: "draft", revision: 0, created_at: time, updated_at: time, display_title: "Project source", output_policy: outputPolicy, project_id: projectId, agent_session_ids: [], run_task_ids: source === "admission" ? [taskId] : [] }, null);
  const workspace = { schema_version: 1 as const, task_id: taskId, created_at: time, updated_at: time, display_title: "Project source", output_policy: source === "initialization" ? "project" as const : outputPolicy, project_id: projectId };
  await workspaces.create(workspace);
  await tasks.saveMetadata(taskId, { task_id: taskId, created_at: time, status: "pending", input: source === "initialization" ? { schema_version: 1, kind: "creation-workspace", task_session_id: sessionId, original_sha256: original.identity_digest } : request });
  if (source === "admission") await tasks.saveRun({ schema_version: 1, task_id: taskId, created_at: time, updated_at: time, pipeline_id: "test", pipeline_version: "1.0.0", provider_invocation_scope: "direct", status: "running", origin: { kind: "creation", operation_id: admission.operation_id, task_session_id: sessionId } });
  const owner = { schema_version: 2, session_id: sessionId, original_sha256: original.identity_digest, source, source_operation_id: original.operation_id, task_id: taskId, root_id: `root_${projectId}`, root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000002", root_revision: 0, scope, created_at: time, writable_prefixes: [], revision: 0, revoked: false };
  if (createOwner) await owners.create(owner);
  const files = { workspaceRoot: vi.fn(async () => ({ root_identity: owner.root_identity, revision: 0 })) };
  const authority = new WorkspaceAuthority({ root, tasksRoot, files: files as never, now: () => Date.parse(time) });
  const resources = new TaskResourceStore(tasksRoot), resource = await resources.putJson(taskId, { source: "retained bytes" });
  const retained = await resources.resolve(resource, signal);
  const sourceTask = { task_session_id: sessionId, task_id: taskId, original_owner_digest: original.identity_digest, scope, work_id: document.id, resource, byte_count: retained.size };
  return { root, tasksRoot, tasks, workspaces, metadata, owners, sessions, admissions, admission, original, state, operation, workspace, owner, files, authority, sourceTask };
}

it.each([true, false])("gives %s existing-owner state the same output directory defaults while retaining saved denials", async createOwner => {
  const f = await fixture("admission", "global", createOwner);
  const grant = await f.authority.skillGrant(sessionId);
  for (const path of ["onepix-output", "onepix-output/task_previous/notes.txt"]) {
    expect(workspacePathAllows(grant, path, "read")).toBe(true);
    expect(workspacePathAllows(grant, path, "write")).toBe(true);
  }
  expect(workspacePathAllows(grant, "onepix-output/task_previous/media/video.mp4", "read")).toBe(true);
  expect(workspacePathAllows(grant, "onepix-output/task_previous/media/video.mp4", "write")).toBe(false);
  expect(workspacePathAllows(grant, "source.txt", "write")).toBe(false);
  await f.owners.updateGrant(sessionId, 0, { writable_prefixes: [""], revoked: false, path_permissions: [
    { schema_version: 1, path: "onepix-output", write: false },
    { schema_version: 1, path: "onepix-output/task_previous/media/video.mp4", write: true },
    { schema_version: 1, path: "onepix-output/task_previous/notes.txt", write: true },
  ] });
  const reopened = new WorkspaceAuthority({ root: f.root, tasksRoot: f.tasksRoot, files: f.files as never, now: () => Date.parse(time) });
  const updated = await reopened.skillGrant(sessionId);
  expect(workspacePathAllows(updated, "onepix-output/task_previous/media/video.mp4", "write")).toBe(false);
  expect(workspacePathAllows(updated, "onepix-output/task_previous/notes.txt", "write")).toBe(true);
  expect((await reopened.viewGrant(sessionId)).path_permissions).toEqual([
    { schema_version: 1, path: "onepix-output", write: false },
    { schema_version: 1, path: "onepix-output/task_previous/media/video.mp4", write: true },
    { schema_version: 1, path: "onepix-output/task_previous/notes.txt", write: true },
  ]);
});

it("opens an admission-backed project source without replacing its selected global run destination", async () => {
  const f = await fixture("admission", "global", false);
  expect(await f.authority.describe(sessionId)).toMatchObject({ task_id: taskId, root_id: `root_${projectId}` });
  expect(await f.workspaces.load(taskId)).toEqual(f.workspace);
  expect((await f.owners.get(sessionId))?.scope).toEqual(scope);
  expect(await f.authority.assetDirectoryAdmission({ session_id: sessionId }, signal)).toMatchObject({ source_scopes: [scope, { kind: "global" }] });
  await f.owners.updateGrant(sessionId, 0, { writable_prefixes: [], revoked: false, source_read_revoked: true });
  await expect(f.authority.assetDirectoryAdmission({ session_id: sessionId }, signal)).rejects.toThrow("asset_source_scope_denied");
});

it("restores a missing admission workspace with its authenticated selected destination", async () => {
  const f = await fixture();
  await rename(join(f.tasksRoot, taskId, "workspace.json"), join(f.tasksRoot, taskId, "retained-workspace.json"));
  expect(await f.authority.describe(sessionId)).toMatchObject({ task_id: taskId });
  expect(await f.workspaces.load(taskId)).toEqual(f.workspace);
});

it.each(["admission", "initialization"] as const)("verifies retained project source task bytes for %s with a selected global destination", async source => {
  const f = await fixture(source);
  await expect(verifyCreationSourceTask(f.root, f.tasksRoot, f.sourceTask, signal)).resolves.toStrictEqual({
    mediaType: "application/json",
    size: f.sourceTask.byte_count,
  });
  expect((await f.workspaces.load(taskId))?.output_policy).toBe(source === "initialization" ? "project" : "global");
  expect((await f.owners.get(sessionId))?.scope).toEqual(scope);
  await expect(verifyCreationSourceTask(f.root, f.tasksRoot, {
    ...f.sourceTask, byte_count: f.sourceTask.byte_count + 1,
  }, signal)).rejects.toThrow("source_adoption_resource_mismatch");
});

it.each(["admission", "initialization"] as const)("rejects a global source claim before reading retained %s project bytes", async source => {
  const f = await fixture(source);
  const resolve = vi.spyOn(TaskResourceStore.prototype, "resolve");
  await expect(verifyCreationSourceTask(f.root, f.tasksRoot, {
    ...f.sourceTask, scope: { kind: "global" },
  }, signal)).rejects.toThrow("source_adoption_work_access_denied");
  expect(resolve).not.toHaveBeenCalled();
});

it.each(["destination", "metadata-project", "workspace-project", "owner-task", "original-digest", "revoked"] as const)("rejects an admission source with mismatched %s evidence", async change => {
  const f = await fixture();
  if (change === "destination" || change === "metadata-project") {
    const metadata = (await f.metadata.get(sessionId))!;
    vi.spyOn(FileTaskSessionStore.prototype, "get").mockResolvedValue({ ...metadata, ...(change === "destination" ? { output_policy: "project" as const } : { project_id: `project_${"z".repeat(26)}` }) });
  }
  if (change === "workspace-project") {
    const workspace = { ...f.workspace, project_id: `project_${"z".repeat(26)}` };
    vi.spyOn(FsTaskWorkspaceStore.prototype, "load").mockResolvedValue(workspace);
    vi.spyOn(FsTaskWorkspaceStore.prototype, "loadSnapshot").mockResolvedValue(workspace);
  }
  if (change === "owner-task" || change === "original-digest") {
    const owner = (await f.owners.get(sessionId))!;
    vi.spyOn(FileWorkspaceOwnerStore.prototype, "get").mockResolvedValue({ ...owner, ...(change === "owner-task" ? { task_id: "task_foreign" } : { original_sha256: "f".repeat(64) }) });
  }
  if (change === "revoked") await f.owners.updateGrant(sessionId, 0, { writable_prefixes: [], revoked: true });
  await expect(f.authority.describe(sessionId)).rejects.toThrow(/workspace_(owner|task|not_authorized)/u);
  await expect(verifyCreationSourceTask(f.root, f.tasksRoot, f.sourceTask, signal)).rejects.toThrow(/source_adoption_(work_access_denied|task_owner_mismatch)/u);
});

it("keeps initialization scratch tasks bound to the project source despite a selected global destination", async () => {
  const f = await fixture("initialization");
  const workspace = { ...f.workspace, output_policy: "global" as const };
  vi.spyOn(FsTaskWorkspaceStore.prototype, "load").mockResolvedValue(workspace);
  vi.spyOn(FsTaskWorkspaceStore.prototype, "loadSnapshot").mockResolvedValue(workspace);
  await expect(f.authority.describe(sessionId)).rejects.toThrow("workspace_task_mismatch");
  await expect(verifyCreationSourceTask(f.root, f.tasksRoot, f.sourceTask, signal)).rejects.toThrow("source_adoption_task_owner_mismatch");
});

it.each(["global", "project"] as const)("publishes through an admission source owner to the selected %s destination", async outputPolicy => {
  const f = await fixture("admission", outputPolicy), publishId = "task_publish_run";
  const { schema_version: _version, identity_digest: _identity, input_digest: _input, admitted_at: _at, intent_journal_revision: _revision, source: _source, ...base } = f.admission;
  const input = { ...base, task_id: publishId, operation_id: "publish_admission", workspace_output_owner: { schema_version: 1, task_session_id: sessionId, task_id: taskId, original_sha256: f.owner.original_sha256 } };
  const admission = creationAdmissionSchema.parse({ ...input, schema_version: 2, source: { kind: "direct" }, identity_digest: hash({ kind: "direct", ...input }), input_digest: f.admission.input_digest, admitted_at: time, intent_journal_revision: null });
  await f.admissions.save(admission);
  await f.sessions.save({ ...f.state, revision: 1, operations: [...f.state.operations, f.operation(admission)] }, 0);
  const metadata = (await f.metadata.get(sessionId))!;
  await f.metadata.save({ ...metadata, revision: 1, run_task_ids: [taskId, publishId] }, 0);
  await f.workspaces.create({ ...f.workspace, task_id: publishId });
  await f.tasks.saveRun({ schema_version: 1, task_id: publishId, created_at: time, updated_at: time, pipeline_id: "test", pipeline_version: "1.0.0", provider_invocation_scope: "direct", status: "running", origin: { kind: "creation", operation_id: admission.operation_id, task_session_id: sessionId } });
  const resolved = await new WorkspacePublicationOwnerResolver({ root: f.root, tasksRoot: f.tasksRoot }).resolve(publishId);
  expect(resolved).toMatchObject({ output_owner_task_id: taskId, workspace: { task_id: taskId, project_id: projectId, output_policy: outputPolicy } });
  if (outputPolicy === "global") {
    expect(resolved).not.toHaveProperty("expected_root_identity");
    expect(resolved).not.toHaveProperty("expected_root_revision");
  } else expect(resolved).toMatchObject({ expected_root_identity: f.owner.root_identity, expected_root_revision: 0 });
});

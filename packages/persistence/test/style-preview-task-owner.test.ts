import { mkdir, mkdtemp, readFile, readdir, rm, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { unwrapResource, type ResourceMutationContext } from "@onepix/application";
import { FileStylePreviewTaskOwner } from "../src/style-preview-task-owner.js";
import { FsTaskStore } from "../src/task-store.js";
import { FsTaskWorkspaceStore } from "../src/task-workspace-store.js";
import { FsProjectRepository } from "../src/project-repository.js";
import { resourceRefSchema } from "@onepix/domain";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
const task = `task_${"p".repeat(26)}`;
const scope = { kind: "global" } as const;
const context: ResourceMutationContext = { actor: "agent", task_scope: scope, allow_global: true, operation_id: "resource_operation_style_preview", timestamp: "2026-09-08T00:00:00Z" };
const request = {
  schema_version: 1 as const, purpose: "representative" as const,
  style: { kind: "style" as const, id: "style.documentary", scope, revision: 0, digest: "a".repeat(64) },
  scene_digest: "b".repeat(64), budget: { max_render_attempts: 4, max_duration_ms: 60_000 },
  media_budget: {
    policy_version: 1 as const,
    composition: { max_attempts: 1 as const, max_input_bytes: 256 * 1024 * 1024, max_output_bytes: 512 * 1024 * 1024, max_duration_ms: 120_000 },
    thumbnail: { max_attempts: 1 as const, max_input_bytes: 512 * 1024 * 1024, max_output_bytes: 24 * 1024 * 1024, max_duration_ms: 30_000 },
  },
};
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "onepix-style-preview-owner-")); roots.push(root);
  const tasksRoot = join(root, "tasks");
  const projects = new FsProjectRepository(join(root, "projects"));
  const options = { root, tasksRoot, projects, ids: { nextTaskId: () => task } };
  return { root, tasksRoot, options, projects, tasks: new FsTaskStore(tasksRoot), workspaces: new FsTaskWorkspaceStore(tasksRoot) };
}

it("persists the original operation before creating a real task and resumes the same owner after interruption", async () => {
  const test = await setup();
  const failed = await new FileStylePreviewTaskOwner({ ...test.options, hooks: { afterAdmission: async () => { throw new Error("interrupted"); } } }).ensure(context, request);
  expect(failed).toMatchObject({ status: "error", error: { code: "recovery_required" } });
  expect(await test.workspaces.load(task)).toBeUndefined();
  const owner = new FileStylePreviewTaskOwner({ ...test.options, ids: { nextTaskId: () => { throw new Error("must retain admitted identity"); } } });
  const admitted = unwrapResource(await owner.ensure(context, request));
  expect(admitted.task_id).toBe(task);
  expect(await test.workspaces.load(task)).toMatchObject({ task_id: task, output_policy: "global", created_at: context.timestamp });
  expect((await test.workspaces.load(task))?.project_id).toBeUndefined();
  expect(await test.tasks.loadMetadata(task)).toMatchObject({ task_id: task, status: "pending", input: { kind: "style-preview", admission: admitted } });
  expect(await test.tasks.loadRun(task)).toBeUndefined();
  expect(unwrapResource(await owner.ensure(context, request))).toEqual(admitted);
  const changed = await owner.ensure(context, { ...request, scene_digest: "c".repeat(64) });
  expect(changed).toMatchObject({ status: "error", error: { code: "operation_conflict" } });
  expect((await test.tasks.loadMetadata(task))?.input.admission).toEqual(admitted);
  const changedBudget = await owner.ensure(context, { ...request, media_budget: { ...request.media_budget, composition: { ...request.media_budget.composition, max_duration_ms: 60_000 } } });
  expect(changedBudget).toMatchObject({ status: "error", error: { code: "operation_conflict" } });
  expect((await test.tasks.loadMetadata(task))?.input.admission).toEqual(admitted);
});

it("does not claim or overwrite an existing unrelated task when a generated ID collides", async () => {
  const test = await setup();
  const foreign = { task_id: task, status: "pending" as const, created_at: context.timestamp, input: { user: "original source task" } };
  await test.tasks.saveMetadata(task, foreign);
  const original = await readFile(join(test.tasksRoot, task, "metadata.json"));
  const result = await new FileStylePreviewTaskOwner(test.options).ensure(context, request);
  expect(result).toMatchObject({ status: "error", error: { code: "revision_conflict" } });
  expect(await readFile(join(test.tasksRoot, task, "metadata.json"))).toEqual(original);
  expect(await test.workspaces.load(task)).toBeUndefined();
  expect(await readdir(join(test.tasksRoot, task))).toEqual(["metadata.json"]);
});

it("uses the style's project scope for its representative owner and rejects access from other projects", async () => {
  const test = await setup();
  const projectScope = { kind: "project" as const, project_id: `project_${"a".repeat(26)}` };
  const projectRequest = { ...request, style: { ...request.style, scope: projectScope } };
  const owner = new FileStylePreviewTaskOwner(test.options);
  expect(await owner.ensure(context, projectRequest)).toMatchObject({ status: "error", error: { code: "scope_denied" } });
  expect(await owner.ensure({ ...context, task_scope: projectScope }, projectRequest)).toMatchObject({ status: "error", error: { code: "not_found" } });
  const projectRoot = join(test.root, "source-project"); await mkdir(projectRoot);
  await test.projects.create({ schema_version: 1, project_id: projectScope.project_id, root_path: projectRoot, display_name: "Preview project", created_at: context.timestamp, updated_at: context.timestamp });
  const admission = unwrapResource(await owner.ensure({ ...context, task_scope: projectScope }, projectRequest));
  expect(admission.scope).toEqual(projectScope);
  expect(await test.workspaces.load(task)).toMatchObject({ project_id: projectScope.project_id, output_policy: "project" });
  const other = { ...context, task_scope: { ...projectScope, project_id: `project_${"b".repeat(26)}` } };
  expect(await owner.ensure(other, projectRequest)).toMatchObject({ status: "error", error: { code: "scope_denied" } });
});

it("completes only the original preview metadata and keeps its first manifest and timestamp on replay", async () => {
  const test = await setup(), owner = new FileStylePreviewTaskOwner(test.options);
  const admission = unwrapResource(await owner.ensure(context, request));
  const manifest = resourceRefSchema.parse({ schema_version: 1, id: `res_${"a".repeat(26)}`, task_id: task, digest: "d".repeat(64) });
  const timestamp = "2026-09-08T00:01:00Z";
  const first = unwrapResource(await owner.complete(context, admission, manifest, timestamp));
  expect(first).toMatchObject({ task_id: task, status: "completed", created_at: context.timestamp, completed_at: timestamp, input: { kind: "style-preview", admission }, result: { manifest_ref: manifest } });
  const original = await readFile(join(test.tasksRoot, task, "metadata.json"));
  expect(unwrapResource(await new FileStylePreviewTaskOwner(test.options).complete(context, admission, manifest, "2026-09-08T00:02:00Z"))).toEqual(first);
  expect(await readFile(join(test.tasksRoot, task, "metadata.json"))).toEqual(original);
  expect(await owner.complete(context, admission, { ...manifest, digest: "e".repeat(64) }, timestamp)).toMatchObject({ status: "error", error: { code: "revision_conflict" } });
  expect(await owner.complete(context, { ...admission, task_id: `task_${"q".repeat(26)}` }, manifest, timestamp)).toMatchObject({ status: "error" });
  expect(await owner.complete({ ...context, operation_id: "resource_operation_foreign" }, admission, manifest, timestamp)).toMatchObject({ status: "error" });
  expect(await readFile(join(test.tasksRoot, task, "metadata.json"))).toEqual(original);
  expect(await test.tasks.loadRun(task)).toBeUndefined();
  expect(unwrapResource(await owner.ensure(context, request))).toEqual(admission);
});

it("verifies original preview ownership without repairing a replaced task directory", async () => {
  const test = await setup(), owner = new FileStylePreviewTaskOwner(test.options);
  const admission = unwrapResource(await owner.ensure(context, request));
  const verified = unwrapResource(await owner.verify(context));
  expect(verified.admission).toEqual(admission);
  await rename(join(test.tasksRoot, task), join(test.tasksRoot, `${task}-preserved`));
  await mkdir(join(test.tasksRoot, task));
  expect(await owner.verify(context, verified.directory_digest)).toMatchObject({ status: "error" });
  expect(await readdir(join(test.tasksRoot, task))).toEqual([]);
  expect(JSON.parse(await readFile(join(test.tasksRoot, `${task}-preserved`, "style-preview-owner.json"), "utf8"))).toEqual(admission);
});

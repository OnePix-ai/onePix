import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import {
  taskWorkspaceSelectionSchema,
  type AgentDocumentViewV1,
  type ProjectFilePageV1,
  type ProjectFilePreviewV1,
  type WorkspaceFileScopeV1,
} from "@onepix/contracts";
import { resourceRefSchema } from "@onepix/domain";
import {
  FsProjectRepository,
  FsTaskWorkspaceStore,
  type TaskWorkspaceStore,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ProjectService,
  type ProjectServiceFilePort,
} from "../src/main/project-service.js";

const PROJECT_ID = `project_${"a".repeat(26)}` as const;
const SECOND_PROJECT_ID = `project_${"b".repeat(26)}` as const;
const SELECTION_IDS = [
  `project_selection_${"c".repeat(26)}`,
  `project_selection_${"d".repeat(26)}`,
  `project_selection_${"e".repeat(26)}`,
  `project_selection_${"f".repeat(26)}`,
] as const;

describe("ProjectService", () => {
  let root = "";
  let projectsRoot = "";
  let tasksRoot = "";
  let selectedRoot = "";
  let relocatedRoot = "";
  let now = Date.parse("2026-08-12T09:00:00.000Z");
  let nextProject = 0;
  let nextSelection = 0;
  let pickerResults: Array<{ canceled: boolean; filePaths: readonly string[] }> = [];
  const picker = vi.fn(async () => pickerResults.shift() ?? {
    canceled: true,
    filePaths: [],
  });
  const invalidated: WorkspaceFileScopeV1[] = [];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "onepix-project-service-"));
    projectsRoot = join(root, "projects");
    tasksRoot = join(root, "tasks");
    selectedRoot = join(root, "春季新品");
    relocatedRoot = join(root, "已迁移");
    await Promise.all([
      mkdir(selectedRoot),
      mkdir(relocatedRoot),
    ]);
    now = Date.parse("2026-08-12T09:00:00.000Z");
    nextProject = 0;
    nextSelection = 0;
    pickerResults = [];
    picker.mockClear();
    invalidated.length = 0;
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  function filePort(): ProjectServiceFilePort {
    return {
      invalidateScope: (scope) => invalidated.push(scope),
      list: async () => ({
        cursor: null,
        items: [],
        schema_version: 1,
        scope: { kind: "global" },
        scope_revision: 0,
      }) satisfies ProjectFilePageV1,
      openFolder: async () => undefined,
      preview: async () => ({
        kind: "unsupported",
        label: "brief.txt",
        node_id: `project_node_${"g".repeat(26)}`,
        schema_version: 1,
      }) satisfies ProjectFilePreviewV1,
      reference: async () => ({
        display_name: "clip.mp4",
        resource: resourceRefSchema.parse({
          digest: "d".repeat(64),
          id: `res_${"h".repeat(26)}`,
          schema_version: 1,
          task_id: "task_1",
        }),
      }),
      referenceForAgent: async () => ({
        display_label: "brief.txt",
        document_id: "doc_1",
        scope: { id: "global", kind: "user" },
        source_sha256: "e".repeat(64),
      }) satisfies AgentDocumentViewV1,
    };
  }

  function service(files = filePort()) {
    return new ProjectService({
      clock: { now: () => new Date(now) },
      files,
      nextProjectId: () => [PROJECT_ID, SECOND_PROJECT_ID][nextProject++]!,
      nextSelectionId: () => SELECTION_IDS[nextSelection++]!,
      picker: { showOpenDialog: picker },
      projects: new FsProjectRepository(projectsRoot),
      workspaces: new FsTaskWorkspaceStore(tasksRoot),
    });
  }

  it("returns one five-minute opaque folder selection and no path", async () => {
    pickerResults.push({ canceled: false, filePaths: [selectedRoot] });

    const selection = await service().pickFolder();

    expect(picker).toHaveBeenCalledTimes(1);
    expect(picker).toHaveBeenCalledWith({ properties: ["openDirectory"] });
    expect(selection).toEqual({
      derived_display_name: basename(selectedRoot),
      expires_at: "2026-08-12T09:05:00.000Z",
      selection_id: SELECTION_IDS[0],
    });
    expect(JSON.stringify(selection)).not.toContain(root);
  });

  it("treats a cancelled picker as an empty successful value", async () => {
    pickerResults.push({ canceled: true, filePaths: [] });

    await expect(service().pickFolder()).resolves.toBeUndefined();
    expect(picker).toHaveBeenCalledTimes(1);
  });

  it("persists only after confirmation, canonicalizes the root, and consumes a grant once", async () => {
    const selectedAlias = join(root, "folder-alias");
    await symlink(selectedRoot, selectedAlias, "dir");
    pickerResults.push({ canceled: false, filePaths: [selectedAlias] });
    const projects = new FsProjectRepository(projectsRoot);
    const target = service();
    const selection = await target.pickFolder();
    expect(await projects.list()).toEqual([]);

    const created = await target.create(selection!.selection_id, "确认名称");

    expect(created).toEqual({
      availability: "available",
      display_name: "确认名称",
      project_id: PROJECT_ID,
      revision: 0,
      schema_version: 1,
    });
    expect((await projects.get(PROJECT_ID))?.root_path).toBe(
      await realpath(selectedRoot),
    );
    await expect(
      target.create(selection!.selection_id, "重放"),
    ).rejects.toMatchObject({ code: "PROJECT_INVALID_SELECTION" });
  });

  it("rejects an expired folder selection without persisting it", async () => {
    pickerResults.push({ canceled: false, filePaths: [selectedRoot] });
    const target = service();
    const selection = await target.pickFolder();
    now += 5 * 60_000;

    await expect(
      target.create(selection!.selection_id, "过期项目"),
    ).rejects.toMatchObject({ code: "PROJECT_INVALID_SELECTION" });
    await expect(target.list()).resolves.toEqual([]);
  });

  it("relocates with its own picker, increments revision, and invalidates prior file grants", async () => {
    pickerResults.push(
      { canceled: false, filePaths: [selectedRoot] },
      { canceled: false, filePaths: [relocatedRoot] },
    );
    const target = service();
    const selection = await target.pickFolder();
    await target.create(selection!.selection_id, "项目");

    const relocated = await target.relocate(PROJECT_ID, 0);

    expect(picker).toHaveBeenCalledTimes(2);
    expect(relocated).toMatchObject({ project_id: PROJECT_ID, revision: 1 });
    expect(invalidated).toContainEqual({ kind: "project", project_id: PROJECT_ID });
  });

  it("renames only repository metadata and reports stale revisions as PROJECT_CONFLICT", async () => {
    pickerResults.push({ canceled: false, filePaths: [selectedRoot] });
    const target = service();
    const selection = await target.pickFolder();
    await target.create(selection!.selection_id, "旧名称");
    await writeFile(join(selectedRoot, "user.txt"), "preserve");

    const renamed = await target.rename(PROJECT_ID, "新名称", 0);

    expect(renamed).toMatchObject({ display_name: "新名称", revision: 1 });
    await expect(readFile(join(selectedRoot, "user.txt"), "utf8")).resolves.toBe(
      "preserve",
    );
    await expect(target.rename(PROJECT_ID, "冲突", 0)).rejects.toMatchObject({
      code: "PROJECT_CONFLICT",
    });
  });

  it("removes only repository metadata and preserves the user folder", async () => {
    pickerResults.push({ canceled: false, filePaths: [selectedRoot] });
    const target = service();
    const selection = await target.pickFolder();
    await target.create(selection!.selection_id, "项目");
    await writeFile(join(selectedRoot, "user.txt"), "preserve");

    await expect(target.remove(PROJECT_ID, 0)).resolves.toEqual({ removed: true });

    await expect(readFile(join(selectedRoot, "user.txt"), "utf8")).resolves.toBe(
      "preserve",
    );
    await expect(target.list()).resolves.toEqual([]);
  });

  it("creates immutable task workspace records only for available projects", async () => {
    pickerResults.push({ canceled: false, filePaths: [selectedRoot] });
    const target = service();
    const selection = await target.pickFolder();
    await target.create(selection!.selection_id, "项目");
    const workspace = taskWorkspaceSelectionSchema.parse({
      display_title: "项目任务",
      output_policy: "project",
      project_id: PROJECT_ID,
    });

    await target.createTaskWorkspaces(["task_root", "task_child"], workspace);

    const store = new FsTaskWorkspaceStore(tasksRoot);
    await expect(store.load("task_root")).resolves.toMatchObject({
      display_title: "项目任务",
      output_policy: "project",
      project_id: PROJECT_ID,
    });
    await rm(selectedRoot, { recursive: true });
    await expect(
      target.createTaskWorkspaces(["task_unavailable"], workspace),
    ).rejects.toMatchObject({ code: "PROJECT_UNAVAILABLE" });
  });

  it("removes only workspace records created before an atomic batch failure", async () => {
    const created: string[] = [];
    const deleted: string[] = [];
    const workspaces: TaskWorkspaceStore = {
      async create(record) {
        if (record.task_id === "task_child") throw new Error("write failed");
        created.push(record.task_id);
      },
      async delete(taskId) {
        deleted.push(taskId);
        return true;
      },
      async load() {
        return undefined;
      },
      async rename() {
        throw new Error("not used");
      },
    };
    const target = new ProjectService({
      clock: { now: () => new Date(now) },
      files: filePort(),
      nextProjectId: () => PROJECT_ID,
      nextSelectionId: () => SELECTION_IDS[0],
      picker: { showOpenDialog: picker },
      projects: new FsProjectRepository(projectsRoot),
      workspaces,
    });

    await expect(target.createTaskWorkspaces(
      ["task_root", "task_child"],
      { display_title: "新任务", output_policy: "global" },
    )).rejects.toMatchObject({ code: "TASK_WORKSPACE_UNAVAILABLE" });
    expect(created).toEqual(["task_root"]);
    expect(deleted).toEqual(["task_root"]);
  });
});

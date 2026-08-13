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
  TaskWorkspaceRetryableDeleteError,
  type TaskWorkspaceOwnership,
  type TaskWorkspaceStore,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ProjectService,
  ProjectServiceError,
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
      deleteAgentReferenceIfOwned: async () => undefined,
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
        ownership: Object.freeze({}),
        view: {
          display_label: "brief.txt",
          document_id: "doc_1",
          scope: { id: "global", kind: "user" },
          source_sha256: "e".repeat(64),
        } satisfies AgentDocumentViewV1,
      }),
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

  it("reuses an expired selection ID without retaining lifetime grant history", async () => {
    const nextSelectionId = vi.fn(() => SELECTION_IDS[0]);
    const target = serviceWithSelectionIds(nextSelectionId);
    for (let index = 0; index < 1_100; index += 1) {
      pickerResults.push({ canceled: false, filePaths: [selectedRoot] });
      await expect(target.pickFolder()).resolves.toMatchObject({
        selection_id: SELECTION_IDS[0],
      });
      now += 5 * 60_000;
    }
    expect(nextSelectionId).toHaveBeenCalledTimes(1_100);
  });

  it("retries live selection ID collisions before issuing a unique grant", async () => {
    const ids = [SELECTION_IDS[0], SELECTION_IDS[0], SELECTION_IDS[1]];
    const nextSelectionId = vi.fn(() => ids.shift()!);
    const target = serviceWithSelectionIds(nextSelectionId);
    pickerResults.push(
      { canceled: false, filePaths: [selectedRoot] },
      { canceled: false, filePaths: [relocatedRoot] },
    );

    await expect(target.pickFolder()).resolves.toMatchObject({
      selection_id: SELECTION_IDS[0],
    });
    await expect(target.pickFolder()).resolves.toMatchObject({
      selection_id: SELECTION_IDS[1],
    });
    expect(nextSelectionId).toHaveBeenCalledTimes(3);
  });

  it("fails closed after bounded selection ID collision retries", async () => {
    const nextSelectionId = vi.fn(() => SELECTION_IDS[0]);
    const target = serviceWithSelectionIds(nextSelectionId);
    pickerResults.push(
      { canceled: false, filePaths: [selectedRoot] },
      { canceled: false, filePaths: [relocatedRoot] },
    );
    await target.pickFolder();

    await expect(target.pickFolder()).rejects.toMatchObject({
      code: "PROJECT_UNAVAILABLE",
    });
    expect(nextSelectionId.mock.calls.length).toBeGreaterThan(2);
    expect(nextSelectionId.mock.calls.length).toBeLessThanOrEqual(33);
  });

  it("quarantines a consumed selection ID until its original replay window expires", async () => {
    const ids = [SELECTION_IDS[0], SELECTION_IDS[0], SELECTION_IDS[1], SELECTION_IDS[0]];
    const target = serviceWithSelectionIds(() => ids.shift()!);
    pickerResults.push(
      { canceled: false, filePaths: [selectedRoot] },
      { canceled: false, filePaths: [relocatedRoot] },
      { canceled: false, filePaths: [relocatedRoot] },
    );
    const first = await target.pickFolder();
    await target.create(first!.selection_id, "项目");

    await expect(target.pickFolder()).resolves.toMatchObject({
      selection_id: SELECTION_IDS[1],
    });
    now += 5 * 60_000;
    await expect(target.pickFolder()).resolves.toMatchObject({
      selection_id: SELECTION_IDS[0],
    });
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
    const ownerships = new Map<TaskWorkspaceOwnership, string>();
    const ownership = (taskId: string) => {
      const value = Object.freeze(Object.create(null)) as TaskWorkspaceOwnership;
      ownerships.set(value, taskId);
      return value;
    };
    const workspaces: TaskWorkspaceStore = {
      async create(record) {
        if (record.task_id === "task_child") throw new Error("write failed");
        created.push(record.task_id);
      },
      async createOwned(record) {
        if (record.task_id === "task_child") {
          return { error: new Error("write failed"), status: "failed" };
        }
        created.push(record.task_id);
        return { ownership: ownership(record.task_id), status: "created" };
      },
      async delete(taskId) {
        deleted.push(taskId);
        return true;
      },
      async deleteIfOwned(value) {
        deleted.push(ownerships.get(value)!);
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

  it("cleans the current artifact when create rejects after publication", async () => {
    const owned = Object.freeze(Object.create(null)) as TaskWorkspaceOwnership;
    const deleted: string[] = [];
    const workspaces = workspaceStore({
      createOwned: async () => ({
        error: new Error("final sync failed"),
        ownership: owned,
        status: "failed",
      }),
      deleteIfOwned: async (ownership) => {
        deleted.push(ownership === owned ? "task_root" : "unexpected");
        return true;
      },
    });
    const target = serviceWithWorkspaces(workspaces);

    await expect(target.createTaskWorkspaces(
      ["task_root"],
      { display_title: "新任务", output_policy: "global" },
    )).rejects.toMatchObject({ code: "TASK_WORKSPACE_UNAVAILABLE" });
    expect(deleted).toEqual(["task_root"]);
  });

  it("completes owned workspace cleanup sequentially in exact reverse order", async () => {
    const trace: string[] = [];
    const releases = new Map<string, () => void>();
    const ownerships = new Map<TaskWorkspaceOwnership, string>();
    const ownership = (taskId: string) => {
      const value = Object.freeze(Object.create(null)) as TaskWorkspaceOwnership;
      ownerships.set(value, taskId);
      return value;
    };
    const workspaces = workspaceStore({
      createOwned: async (record) =>
        record.task_id === "task_failure"
          ? {
              error: new Error("create failed"),
              ownership: ownership(record.task_id),
              status: "failed",
            }
          : { ownership: ownership(record.task_id), status: "created" },
      deleteIfOwned: async (value) => {
        const taskId = ownerships.get(value)!;
        trace.push(`start:${taskId}`);
        await new Promise<void>((resolve) => releases.set(taskId, resolve));
        trace.push(`end:${taskId}`);
        return true;
      },
    });
    const target = serviceWithWorkspaces(workspaces);
    const pending = target.createTaskWorkspaces(
      ["task_root", "task_child", "task_failure"],
      { display_title: "新任务", output_policy: "global" },
    );
    await vi.waitFor(() => expect(trace).toEqual(["start:task_failure"]));
    releases.get("task_failure")!();
    await vi.waitFor(() => expect(trace).toEqual([
      "start:task_failure",
      "end:task_failure",
      "start:task_child",
    ]));
    releases.get("task_child")!();
    await vi.waitFor(() => expect(trace.at(-1)).toBe("start:task_root"));
    releases.get("task_root")!();

    await expect(pending).rejects.toMatchObject({
      code: "TASK_WORKSPACE_UNAVAILABLE",
    });
    expect(trace).toEqual([
      "start:task_failure",
      "end:task_failure",
      "start:task_child",
      "end:task_child",
      "start:task_root",
      "end:task_root",
    ]);
  });

  it("preserves a preexisting workspace conflict without claiming cleanup ownership", async () => {
    const deleted: string[] = [];
    const workspaces = workspaceStore({
      createOwned: async () => ({
        error: new Error("already exists"),
        status: "failed",
      }),
      deleteIfOwned: async () => {
        deleted.push("unexpected");
        return true;
      },
    });

    await expect(serviceWithWorkspaces(workspaces).createTaskWorkspaces(
      ["task_existing"],
      { display_title: "新任务", output_policy: "global" },
    )).rejects.toMatchObject({ code: "TASK_WORKSPACE_UNAVAILABLE" });
    expect(deleted).toEqual([]);
  });

  it("attempts every cleanup without masking the primary create failure", async () => {
    const primary = new ProjectServiceError("PROJECT_UNAVAILABLE");
    const deleted: string[] = [];
    const ownerships = new Map<TaskWorkspaceOwnership, string>();
    const ownership = (taskId: string) => {
      const value = Object.freeze(Object.create(null)) as TaskWorkspaceOwnership;
      ownerships.set(value, taskId);
      return value;
    };
    const workspaces = workspaceStore({
      createOwned: async (record) =>
        record.task_id === "task_failure"
          ? {
              error: primary,
              ownership: ownership(record.task_id),
              status: "failed",
            }
          : { ownership: ownership(record.task_id), status: "created" },
      deleteIfOwned: async (value) => {
        const taskId = ownerships.get(value)!;
        deleted.push(taskId);
        if (taskId === "task_failure") throw new Error("cleanup failed");
        return true;
      },
    });

    await expect(serviceWithWorkspaces(workspaces).createTaskWorkspaces(
      ["task_root", "task_failure"],
      { display_title: "新任务", output_policy: "global" },
    )).rejects.toBe(primary);
    expect(deleted).toEqual(["task_failure", "task_root"]);
  });

  it("returns an ownership receipt used for safe post-create rollback", async () => {
    const legacyDeletes: string[] = [];
    const ownedDeletes: string[] = [];
    const owned = Object.freeze(Object.create(null)) as TaskWorkspaceOwnership;
    const workspaces = workspaceStore({
      createOwned: async () => ({ ownership: owned, status: "created" }),
      delete: async (taskId) => {
        legacyDeletes.push(taskId);
        return true;
      },
      deleteIfOwned: async (ownership) => {
        ownedDeletes.push(ownership === owned ? "task_root" : "unexpected");
        return false;
      },
    });
    const target = serviceWithWorkspaces(workspaces);

    const receipt = await target.createTaskWorkspaces(
      ["task_root"],
      { display_title: "新任务", output_policy: "global" },
    );
    const other = serviceWithWorkspaces(workspaces);
    await expect(other.deleteTaskWorkspaces(receipt)).rejects.toMatchObject({
      code: "TASK_WORKSPACE_UNAVAILABLE",
    });
    await expect(target.deleteTaskWorkspaces(structuredClone(receipt)))
      .rejects.toMatchObject({ code: "TASK_WORKSPACE_UNAVAILABLE" });
    await expect(target.deleteTaskWorkspaces(Object.freeze(Object.create(null))))
      .rejects.toMatchObject({ code: "TASK_WORKSPACE_UNAVAILABLE" });
    await target.deleteTaskWorkspaces(receipt);
    await expect(target.deleteTaskWorkspaces(receipt)).rejects.toMatchObject({
      code: "TASK_WORKSPACE_UNAVAILABLE",
    });

    expect(legacyDeletes).toEqual([]);
    expect(ownedDeletes).toEqual(["task_root"]);
  });

  it("claims an aggregate workspace receipt before awaiting child cleanup", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const owned = Object.freeze(Object.create(null)) as TaskWorkspaceOwnership;
    let deleteEntries = 0;
    const workspaces = workspaceStore({
      createOwned: async () => ({ ownership: owned, status: "created" }),
      deleteIfOwned: async () => {
        deleteEntries += 1;
        entered.resolve();
        await release.promise;
        return true;
      },
    });
    const target = serviceWithWorkspaces(workspaces);
    const receipt = await target.createTaskWorkspaces(
      ["task_root"],
      { display_title: "新任务", output_policy: "global" },
    );

    const first = target.deleteTaskWorkspaces(receipt);
    await entered.promise;
    let secondStatus: "pending" | "fulfilled" | "rejected" = "pending";
    const second = target.deleteTaskWorkspaces(receipt);
    void second.then(
      () => { secondStatus = "fulfilled"; },
      () => { secondStatus = "rejected"; },
    );
    try {
      await Promise.resolve();
      expect(secondStatus).toBe("rejected");
      expect(deleteEntries).toBe(1);
    } finally {
      release.resolve();
    }

    await expect(first).resolves.toBeUndefined();
    await expect(second).rejects.toMatchObject({ code: "TASK_WORKSPACE_UNAVAILABLE" });
    await expect(target.deleteTaskWorkspaces(receipt)).rejects.toMatchObject({
      code: "TASK_WORKSPACE_UNAVAILABLE",
    });
    expect(deleteEntries).toBe(1);
  });

  it("retries only still-pending ownerships after partial receipt cleanup", async () => {
    const taskIds = ["task_root", "task_child", "task_leaf"] as const;
    const ownerships = new Map<TaskWorkspaceOwnership, string>();
    const consumed = new WeakSet<object>();
    const attempts: string[] = [];
    let childFailed = false;
    const workspaces = workspaceStore({
      createOwned: async (record) => {
        const value = Object.freeze(Object.create(null)) as TaskWorkspaceOwnership;
        ownerships.set(value, record.task_id);
        return { ownership: value, status: "created" };
      },
      deleteIfOwned: async (value) => {
        const taskId = ownerships.get(value)!;
        attempts.push(taskId);
        if (taskId === "task_child" && !childFailed) {
          childFailed = true;
          throw new TaskWorkspaceRetryableDeleteError();
        }
        if (consumed.has(value)) throw new Error("consumed ownership");
        consumed.add(value);
        return true;
      },
    });
    const target = serviceWithWorkspaces(workspaces);
    const receipt = await target.createTaskWorkspaces(
      taskIds,
      { display_title: "新任务", output_policy: "global" },
    );

    await expect(target.deleteTaskWorkspaces(receipt)).rejects.toMatchObject({
      code: "TASK_WORKSPACE_UNAVAILABLE",
    });
    await expect(target.deleteTaskWorkspaces(Object.freeze(Object.create(null))))
      .rejects.toMatchObject({ code: "TASK_WORKSPACE_UNAVAILABLE" });
    await expect(serviceWithWorkspaces(workspaces).deleteTaskWorkspaces(receipt))
      .rejects.toMatchObject({ code: "TASK_WORKSPACE_UNAVAILABLE" });
    expect(attempts).toEqual(["task_leaf", "task_child", "task_root"]);

    await expect(target.deleteTaskWorkspaces(receipt)).resolves.toBeUndefined();
    expect(attempts).toEqual(["task_leaf", "task_child", "task_root", "task_child"]);
    await expect(target.deleteTaskWorkspaces(receipt)).rejects.toMatchObject({
      code: "TASK_WORKSPACE_UNAVAILABLE",
    });
  });

  it("permits only one retry over reduced aggregate workspace authority", async () => {
    const taskIds = ["task_root", "task_child", "task_leaf"] as const;
    const ownerships = new Map<TaskWorkspaceOwnership, string>();
    const attempts: string[] = [];
    const retryEntered = Promise.withResolvers<void>();
    const retryRelease = Promise.withResolvers<void>();
    let childFailed = false;
    let pauseRetry = false;
    const workspaces = workspaceStore({
      createOwned: async (record) => {
        const value = Object.freeze(Object.create(null)) as TaskWorkspaceOwnership;
        ownerships.set(value, record.task_id);
        return { ownership: value, status: "created" };
      },
      deleteIfOwned: async (value) => {
        const taskId = ownerships.get(value)!;
        attempts.push(taskId);
        if (taskId === "task_child" && !childFailed) {
          childFailed = true;
          throw new TaskWorkspaceRetryableDeleteError();
        }
        if (taskId === "task_child" && pauseRetry) {
          retryEntered.resolve();
          await retryRelease.promise;
        }
        return true;
      },
    });
    const target = serviceWithWorkspaces(workspaces);
    const receipt = await target.createTaskWorkspaces(
      taskIds,
      { display_title: "新任务", output_policy: "global" },
    );
    await expect(target.deleteTaskWorkspaces(receipt)).rejects.toMatchObject({
      code: "TASK_WORKSPACE_UNAVAILABLE",
    });
    expect(attempts).toEqual(["task_leaf", "task_child", "task_root"]);

    pauseRetry = true;
    const firstRetry = target.deleteTaskWorkspaces(receipt);
    await retryEntered.promise;
    let secondRetryStatus: "pending" | "fulfilled" | "rejected" = "pending";
    const secondRetry = target.deleteTaskWorkspaces(receipt);
    void secondRetry.then(
      () => { secondRetryStatus = "fulfilled"; },
      () => { secondRetryStatus = "rejected"; },
    );
    try {
      await Promise.resolve();
      expect(secondRetryStatus).toBe("rejected");
      expect(attempts).toEqual([
        "task_leaf",
        "task_child",
        "task_root",
        "task_child",
      ]);
    } finally {
      retryRelease.resolve();
    }

    await expect(firstRetry).resolves.toBeUndefined();
    await expect(secondRetry).rejects.toMatchObject({
      code: "TASK_WORKSPACE_UNAVAILABLE",
    });
    await expect(target.deleteTaskWorkspaces(receipt)).rejects.toMatchObject({
      code: "TASK_WORKSPACE_UNAVAILABLE",
    });
  });

  it("consumes ambiguous failed child authority instead of retrying it", async () => {
    const owned = Object.freeze(Object.create(null)) as TaskWorkspaceOwnership;
    let deleteEntries = 0;
    const target = serviceWithWorkspaces(workspaceStore({
      createOwned: async () => ({ ownership: owned, status: "created" }),
      deleteIfOwned: async () => {
        deleteEntries += 1;
        throw new Error("ambiguous cleanup failure");
      },
    }));
    const receipt = await target.createTaskWorkspaces(
      ["task_root"],
      { display_title: "新任务", output_policy: "global" },
    );

    await expect(target.deleteTaskWorkspaces(receipt)).rejects.toMatchObject({
      code: "TASK_WORKSPACE_UNAVAILABLE",
    });
    await expect(target.deleteTaskWorkspaces(receipt)).rejects.toMatchObject({
      code: "TASK_WORKSPACE_UNAVAILABLE",
    });
    expect(deleteEntries).toBe(1);
  });

  function workspaceStore(
    overrides: Partial<TaskWorkspaceStore>,
  ): TaskWorkspaceStore {
    return {
      create: async () => undefined,
      createOwned: async () => {
        throw new Error("not configured");
      },
      delete: async () => false,
      deleteIfOwned: async () => false,
      load: async () => undefined,
      rename: async () => {
        throw new Error("not used");
      },
      ...overrides,
    };
  }

  function serviceWithWorkspaces(workspaces: TaskWorkspaceStore): ProjectService {
    return new ProjectService({
      clock: { now: () => new Date(now) },
      files: filePort(),
      nextProjectId: () => PROJECT_ID,
      nextSelectionId: () => SELECTION_IDS[0],
      picker: { showOpenDialog: picker },
      projects: new FsProjectRepository(projectsRoot),
      workspaces,
    });
  }

  function serviceWithSelectionIds(nextSelectionId: () => string): ProjectService {
    return new ProjectService({
      clock: { now: () => new Date(now) },
      files: filePort(),
      nextProjectId: () => PROJECT_ID,
      nextSelectionId,
      picker: { showOpenDialog: picker },
      projects: new FsProjectRepository(projectsRoot),
      workspaces: new FsTaskWorkspaceStore(tasksRoot),
    });
  }
});

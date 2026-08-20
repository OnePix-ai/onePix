import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  ProjectId,
  TaskTemplateCreateInputV1,
  TaskTemplateId,
} from "@onepix/domain";
import {
  FsProjectRepository,
  FsTaskTemplateRepository,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { TaskTemplateService } from "../src/main/task-template-service.js";

const PROJECT_A = `project_${"a".repeat(26)}` as ProjectId;
const PROJECT_B = `project_${"b".repeat(26)}` as ProjectId;
const TEMPLATE_A = `task_template_${"a".repeat(26)}` as TaskTemplateId;
const TEMPLATE_B = `task_template_${"b".repeat(26)}` as TaskTemplateId;
const CREATED_AT = "2026-08-19T00:00:00.000Z";

const createInput: TaskTemplateCreateInputV1 = {
  description: "可复用任务草稿",
  display_name: "春季发布",
  draft: { goal: "制作新品发布视频", kind: "agent" },
  project_id: PROJECT_A,
  task_display_title: "春季发布任务",
};

async function captureFailure(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation;
  } catch (error) {
    return error;
  }
  throw new Error("Expected operation to fail");
}

describe("TaskTemplateService", () => {
  let data = "";
  let projectRootA = "";
  let projectRootB = "";
  let projects: FsProjectRepository;
  let templates: FsTaskTemplateRepository;
  let nextIds: TaskTemplateId[];
  let now: Date;

  beforeEach(async () => {
    data = await realpath(await mkdtemp(join(tmpdir(), "onepix-task-template-service-")));
    projectRootA = await realpath(await mkdtemp(join(tmpdir(), "onepix-template-project-a-")));
    projectRootB = await realpath(await mkdtemp(join(tmpdir(), "onepix-template-project-b-")));
    projects = new FsProjectRepository(join(data, "projects"));
    templates = new FsTaskTemplateRepository(join(data, "task-templates"));
    nextIds = [TEMPLATE_A, TEMPLATE_B];
    now = new Date(CREATED_AT);
    await projects.create({
      created_at: CREATED_AT,
      display_name: "春季新品",
      project_id: PROJECT_A,
      root_path: projectRootA,
      schema_version: 1,
      updated_at: CREATED_AT,
    });
  });

  afterEach(async () => {
    await rm(data, { force: true, recursive: true });
    await rm(projectRootA, { force: true, recursive: true });
    await rm(projectRootB, { force: true, recursive: true });
  });

  function service(): TaskTemplateService {
    return new TaskTemplateService({
      clock: { now: () => new Date(now) },
      nextTaskTemplateId: () => nextIds.shift() ?? "invalid-template-id",
      projects,
      templates,
    });
  }

  it("creates, lists, updates, and removes a project-owned template", async () => {
    const manager = service();
    const created = await manager.create(createInput);
    expect(created).toMatchObject({
      ...createInput,
      created_at: CREATED_AT,
      revision: 0,
      schema_version: 1,
      task_template_id: TEMPLATE_A,
      updated_at: CREATED_AT,
    });
    await expect(manager.list(PROJECT_A)).resolves.toEqual([created]);

    now = new Date("2026-08-19T01:00:00.000Z");
    const updated = await manager.update({
      description: "更新后的草稿",
      display_name: "春季发布 2026",
      draft: { kind: "motion", prompt: "镜头缓慢推进" },
      expected_revision: 0,
      task_display_title: "春季发布任务 2026",
      task_template_id: TEMPLATE_A,
    });
    expect(updated).toMatchObject({
      created_at: CREATED_AT,
      project_id: PROJECT_A,
      revision: 1,
      task_template_id: TEMPLATE_A,
      updated_at: "2026-08-19T01:00:00.000Z",
    });

    await expect(manager.remove({
      expected_revision: 1,
      task_template_id: TEMPLATE_A,
    })).resolves.toEqual({ removed: true });
    await expect(manager.list(PROJECT_A)).resolves.toEqual([]);
  });

  it("rejects create and scoped list for a missing project", async () => {
    const manager = service();
    const missing = `project_${"m".repeat(26)}` as ProjectId;

    expect(await captureFailure(manager.create({ ...createInput, project_id: missing })))
      .toMatchObject({ code: "TASK_TEMPLATE_PROJECT_NOT_FOUND", retryable: false });
    expect(await captureFailure(manager.list(missing)))
      .toMatchObject({ code: "TASK_TEMPLATE_PROJECT_NOT_FOUND", retryable: false });
  });

  it("hides orphaned records from unscoped lists without deleting their JSON", async () => {
    const manager = service();
    const created = await manager.create(createInput);
    await projects.remove(PROJECT_A, 0);

    await expect(manager.list()).resolves.toEqual([]);
    await expect(templates.get(created.task_template_id)).resolves.toEqual(created);
  });

  it("maps duplicate names, stale revisions, and missing records to stable codes", async () => {
    const manager = service();
    await manager.create(createInput);

    expect(await captureFailure(manager.create(createInput)))
      .toMatchObject({ code: "TASK_TEMPLATE_NAME_CONFLICT" });
    expect(await captureFailure(manager.update({
      description: "过期",
      display_name: "过期",
      draft: { kind: "motion", prompt: "过期" },
      expected_revision: 1,
      task_display_title: "过期",
      task_template_id: TEMPLATE_A,
    }))).toMatchObject({ code: "TASK_TEMPLATE_CONFLICT" });
    expect(await captureFailure(manager.remove({
      expected_revision: 0,
      task_template_id: TEMPLATE_B,
    }))).toMatchObject({ code: "TASK_TEMPLATE_NOT_FOUND" });
  });

  it("permits the same normalized display name in another project", async () => {
    await projects.create({
      created_at: CREATED_AT,
      display_name: "秋季新品",
      project_id: PROJECT_B,
      root_path: projectRootB,
      schema_version: 1,
      updated_at: CREATED_AT,
    });
    const manager = service();

    await manager.create({ ...createInput, display_name: " Café " });
    await expect(manager.create({
      ...createInput,
      display_name: "Cafe\u0301",
      project_id: PROJECT_B,
    })).resolves.toMatchObject({ project_id: PROJECT_B });
  });

  it("honors cancellation and closes invalid injected IDs without leaking them", async () => {
    const controller = new AbortController();
    controller.abort();
    const manager = service();
    const cancelled = await captureFailure(manager.create(createInput, controller.signal));
    expect(cancelled).toMatchObject({ name: "AbortError" });

    nextIds = [];
    const failure = await captureFailure(manager.create(createInput));
    expect(failure).toMatchObject({ code: "TASK_TEMPLATE_STORAGE_UNAVAILABLE" });
    expect(String(failure)).not.toContain("invalid-template-id");
  });
});

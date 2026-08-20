import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FsProjectRepository, FsTaskTemplateRepository } from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  RenderStyleService,
  TaskTemplateService,
  type RenderStyleRepositoryPort,
  type TaskTemplateRepositoryPort,
} from "../src/index.js";
import {
  templateBundleRefSchema,
  type ProjectId,
  type RenderStyleRecordV1,
  type TaskTemplateCreateInputV1,
  type TaskTemplateId,
  type TaskTemplateRecordV1,
} from "@onepix/domain";

const projectId = `project_${"a".repeat(26)}` as ProjectId;
const taskTemplateId = `task_template_${"b".repeat(26)}` as TaskTemplateId;
const renderStyleId = `render_style_${"c".repeat(26)}`;
const timestamp = "2026-08-20T00:00:00.000Z";
const base = Object.freeze({
  caller_owned: "retained",
  digest: "a".repeat(64),
  id: "onepix.1080x1920.editorial",
  version: "1.0.0",
});
const baseBundle = templateBundleRefSchema.parse({
  digest: base.digest,
  id: base.id,
  version: base.version,
});
const tokens = Object.freeze({
  accent: "#FF5A36",
  ink: "#171717",
  muted: "#6B6B6B",
  surface: "#FFFFFF",
  title_size_px: 72,
});

function renderStyleHarness() {
  const records: RenderStyleRecordV1[] = [];
  const compiler = vi.fn(async ({ revision }: { readonly revision: number }) => templateBundleRefSchema.parse({
    digest: revision === 0 ? "d".repeat(64) : "e".repeat(64),
    id: `onepix.1080x1920.user-${"c".repeat(26)}`,
    version: `1.0.${revision}`,
  }));
  const styles: RenderStyleRepositoryPort = {
    create: vi.fn(async (record) => { records.push(record); return record; }),
    async get(id) { return records.find((record) => record.render_style_id === id); },
    async list() { return Object.freeze([...records]); },
    async remove(id, revision) {
      const index = records.findIndex((record) => record.render_style_id === id && record.revision === revision);
      if (index < 0) return false;
      records.splice(index, 1);
      return true;
    },
    async update(id, revision, replacement) {
      const index = records.findIndex((record) => record.render_style_id === id && record.revision === revision);
      if (index < 0) throw Object.assign(new Error(), { code: "RENDER_STYLE_CONFLICT" });
      const updated = { ...records[index]!, ...replacement, revision: revision + 1 };
      records[index] = updated;
      return updated;
    },
  };
  return {
    compiler,
    service: new RenderStyleService({
      builtins: { async list() { return [base]; } },
      clock: { now: () => new Date(timestamp) },
      compiler: { compile: compiler },
      nextRenderStyleId: () => renderStyleId,
      styles,
    }),
    styles,
  };
}

describe("process-neutral configuration services", () => {
  it("orchestrates task template CRUD through structural domain ports", async () => {
    const records: TaskTemplateRecordV1[] = [];
    const templates: TaskTemplateRepositoryPort = {
      async create(record) { records.push(record); return record; },
      async get(id) { return records.find((record) => record.task_template_id === id); },
      async list(id) { return records.filter((record) => id === undefined || record.project_id === id); },
      async remove(id, revision) {
        const index = records.findIndex((record) => record.task_template_id === id && record.revision === revision);
        if (index < 0) return false;
        records.splice(index, 1);
        return true;
      },
      async update(id, revision, replacement) {
        const index = records.findIndex((record) => record.task_template_id === id && record.revision === revision);
        if (index < 0) throw Object.assign(new Error(), { code: "TASK_TEMPLATE_CONFLICT" });
        const updated = { ...records[index]!, ...replacement, revision: revision + 1 };
        records[index] = updated;
        return updated;
      },
    };
    const service = new TaskTemplateService({
      clock: { now: () => new Date(timestamp) },
      nextTaskTemplateId: () => taskTemplateId,
      projects: {
        async get(id) { return id === projectId ? { project_id: projectId } : undefined; },
        async list() { return [{ project_id: projectId }]; },
      },
      templates,
    });
    const created = await service.create({
      description: "Reusable",
      display_name: "Launch",
      draft: { goal: "Create a launch video", kind: "agent" },
      project_id: projectId,
      task_display_title: "Launch video",
    });
    expect(await service.list(projectId)).toEqual([created]);
    const updated = await service.update({
      description: "Updated",
      display_name: "Launch 2",
      draft: { kind: "motion", prompt: "Slow push" },
      expected_revision: 0,
      task_display_title: "Launch video 2",
      task_template_id: taskTemplateId,
    });
    expect(updated.revision).toBe(1);
    await expect(service.update({
      description: "Stale",
      display_name: "Stale",
      draft: { kind: "motion", prompt: "Stale" },
      expected_revision: 0,
      task_display_title: "Stale",
      task_template_id: taskTemplateId,
    })).rejects.toMatchObject({ code: "TASK_TEMPLATE_CONFLICT" });
    await expect(service.remove({ expected_revision: 1, task_template_id: taskTemplateId }))
      .resolves.toEqual({ removed: true });
  });

  it("retains the caller's complete builtin type while compiling managed styles", async () => {
    const { compiler, service, styles } = renderStyleHarness();
    expect((await service.list()).builtins[0]?.caller_owned).toBe("retained");
    const created = await service.create({
      base_bundle: baseBundle,
      description: "Warm",
      display_name: "Sun",
      tokens,
    });
    expect(created).toMatchObject({ render_style_id: renderStyleId, revision: 0 });
    expect(compiler).toHaveBeenCalledBefore(vi.mocked(styles.create));
    expect(compiler).toHaveBeenCalledWith(expect.objectContaining({
      base_bundle: baseBundle,
      render_style_id: renderStyleId,
    }), undefined);
  });

  it("rejects a forged render-style base identity", async () => {
    const { service } = renderStyleHarness();
    await expect(service.create({
      base_bundle: templateBundleRefSchema.parse({
        digest: "f".repeat(64),
        id: base.id,
        version: base.version,
      }),
      description: "",
      display_name: "Forged",
      tokens,
    })).rejects.toMatchObject({ code: "RENDER_STYLE_BASE_NOT_FOUND" });
  });

  it("updates a render style to a new immutable revision and removes the active head", async () => {
    const { compiler, service } = renderStyleHarness();
    const created = await service.create({
      base_bundle: baseBundle,
      description: "",
      display_name: "Sun",
      tokens,
    });
    const updated = await service.update({
      description: "Brighter",
      display_name: "Sun",
      expected_revision: 0,
      render_style_id: created.render_style_id,
      tokens: { ...tokens, title_size_px: 90 },
    });
    expect(updated.bundle.version).toBe("1.0.1");
    expect(compiler).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 1 }), undefined);
    await expect(service.remove({
      expected_revision: 1,
      render_style_id: updated.render_style_id,
    })).resolves.toEqual({ removed: true });
    await expect(service.list()).resolves.toMatchObject({ managed: [] });
  });

  it.each(["create", "update", "remove"] as const)(
    "returns a committed task-template %s receipt when cancellation arrives after persistence",
    async (operation) => {
      const controller = new AbortController();
      const current: TaskTemplateRecordV1 = {
        created_at: timestamp,
        description: "Current",
        display_name: "Current",
        draft: { goal: "Current", kind: "agent" },
        project_id: projectId,
        revision: 0,
        schema_version: 1,
        task_display_title: "Current",
        task_template_id: taskTemplateId,
        updated_at: timestamp,
      };
      const templates: TaskTemplateRepositoryPort = {
        async create(record) { controller.abort(); return record; },
        async get(id) { return id === taskTemplateId ? current : undefined; },
        async list() { return [current]; },
        async remove() { controller.abort(); return true; },
        async update(_id, _revision, replacement) {
          controller.abort();
          return { ...current, ...replacement, revision: 1 };
        },
      };
      const service = new TaskTemplateService({
        clock: { now: () => new Date(timestamp) },
        nextTaskTemplateId: () => taskTemplateId,
        projects: {
          async get(id) { return id === projectId ? { project_id: projectId } : undefined; },
          async list() { return [{ project_id: projectId }]; },
        },
        templates,
      });
      const result = operation === "create"
        ? service.create({
            description: "Created",
            display_name: "Created",
            draft: { goal: "Created", kind: "agent" },
            project_id: projectId,
            task_display_title: "Created",
          }, controller.signal)
        : operation === "update"
          ? service.update({
              description: "Updated",
              display_name: "Updated",
              draft: { kind: "motion", prompt: "Updated" },
              expected_revision: 0,
              task_display_title: "Updated",
              task_template_id: taskTemplateId,
            }, controller.signal)
          : service.remove({
              expected_revision: 0,
              task_template_id: taskTemplateId,
            }, controller.signal);
      if (operation === "create") {
        await expect(result).resolves.toMatchObject({ revision: 0, task_template_id: taskTemplateId });
      } else if (operation === "update") {
        await expect(result).resolves.toMatchObject({ revision: 1, task_template_id: taskTemplateId });
      } else {
        await expect(result).resolves.toEqual({ removed: true });
      }
      expect(controller.signal.aborted).toBe(true);
    },
  );

  it.each(["create", "update", "remove"] as const)(
    "returns a committed render-style %s receipt when cancellation arrives after persistence",
    async (operation) => {
      const controller = new AbortController();
      const current: RenderStyleRecordV1 = {
        base_bundle: baseBundle,
        bundle: templateBundleRefSchema.parse({
          digest: "d".repeat(64),
          id: `onepix.1080x1920.user-${"c".repeat(26)}`,
          version: "1.0.0",
        }),
        created_at: timestamp,
        description: "Current",
        display_name: "Current",
        render_style_id: renderStyleId,
        revision: 0,
        schema_version: 1,
        tokens,
        updated_at: timestamp,
      };
      const styles: RenderStyleRepositoryPort = {
        async create(record) { controller.abort(); return record; },
        async get(id) { return id === renderStyleId ? current : undefined; },
        async list() { return [current]; },
        async remove() { controller.abort(); return true; },
        async update(_id, _revision, replacement) {
          controller.abort();
          return { ...current, ...replacement, revision: 1 };
        },
      };
      const service = new RenderStyleService({
        builtins: { async list() { return [base]; } },
        clock: { now: () => new Date(timestamp) },
        compiler: {
          async compile({ revision }) {
            return templateBundleRefSchema.parse({
              digest: revision === 0 ? "d".repeat(64) : "e".repeat(64),
              id: `onepix.1080x1920.user-${"c".repeat(26)}`,
              version: `1.0.${revision}`,
            });
          },
        },
        nextRenderStyleId: () => renderStyleId,
        styles,
      });
      const result = operation === "create"
        ? service.create({
            base_bundle: baseBundle,
            description: "Created",
            display_name: "Created",
            tokens,
          }, controller.signal)
        : operation === "update"
          ? service.update({
              description: "Updated",
              display_name: "Updated",
              expected_revision: 0,
              render_style_id: renderStyleId,
              tokens: { ...tokens, title_size_px: 90 },
            }, controller.signal)
          : service.remove({
              expected_revision: 0,
              render_style_id: renderStyleId,
            }, controller.signal);
      if (operation === "create") {
        await expect(result).resolves.toMatchObject({ render_style_id: renderStyleId, revision: 0 });
      } else if (operation === "update") {
        await expect(result).resolves.toMatchObject({ render_style_id: renderStyleId, revision: 1 });
      } else {
        await expect(result).resolves.toEqual({ removed: true });
      }
      expect(controller.signal.aborted).toBe(true);
    },
  );
});

const projectA = `project_${"d".repeat(26)}` as ProjectId;
const projectB = `project_${"e".repeat(26)}` as ProjectId;
const templateA = `task_template_${"d".repeat(26)}` as TaskTemplateId;
const templateB = `task_template_${"e".repeat(26)}` as TaskTemplateId;
const createdAt = "2026-08-19T00:00:00.000Z";
const createInput: TaskTemplateCreateInputV1 = {
  description: "Reusable draft",
  display_name: "Spring launch",
  draft: { goal: "Create a launch video", kind: "agent" },
  project_id: projectA,
  task_display_title: "Spring launch task",
};

async function captureFailure(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation;
  } catch (error) {
    return error;
  }
  throw new Error("Expected operation to fail");
}

describe("TaskTemplateService persistence compatibility", () => {
  let data = "";
  let projectRootA = "";
  let projectRootB = "";
  let projects: FsProjectRepository;
  let templates: FsTaskTemplateRepository;
  let nextIds: TaskTemplateId[];
  let now: Date;

  beforeEach(async () => {
    data = await realpath(await mkdtemp(join(tmpdir(), "onepix-application-task-template-")));
    projectRootA = await realpath(await mkdtemp(join(tmpdir(), "onepix-application-project-a-")));
    projectRootB = await realpath(await mkdtemp(join(tmpdir(), "onepix-application-project-b-")));
    projects = new FsProjectRepository(join(data, "projects"));
    templates = new FsTaskTemplateRepository(join(data, "task-templates"));
    nextIds = [templateA, templateB];
    now = new Date(createdAt);
    await projects.create({
      created_at: createdAt,
      display_name: "Spring product",
      project_id: projectA,
      root_path: projectRootA,
      schema_version: 1,
      updated_at: createdAt,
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

  it("preserves create, list, update, and remove persistence behavior", async () => {
    const manager = service();
    const created = await manager.create(createInput);
    expect(created).toMatchObject({
      ...createInput,
      created_at: createdAt,
      revision: 0,
      schema_version: 1,
      task_template_id: templateA,
      updated_at: createdAt,
    });
    await expect(manager.list(projectA)).resolves.toEqual([created]);

    now = new Date("2026-08-19T01:00:00.000Z");
    const updated = await manager.update({
      description: "Updated draft",
      display_name: "Spring launch 2026",
      draft: { kind: "motion", prompt: "Slow push" },
      expected_revision: 0,
      task_display_title: "Spring launch task 2026",
      task_template_id: templateA,
    });
    expect(updated).toMatchObject({
      created_at: createdAt,
      project_id: projectA,
      revision: 1,
      task_template_id: templateA,
      updated_at: "2026-08-19T01:00:00.000Z",
    });
    await expect(manager.remove({ expected_revision: 1, task_template_id: templateA }))
      .resolves.toEqual({ removed: true });
    await expect(manager.list(projectA)).resolves.toEqual([]);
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
    await projects.remove(projectA, 0);
    await expect(manager.list()).resolves.toEqual([]);
    await expect(templates.get(created.task_template_id)).resolves.toEqual(created);
  });

  it("maps duplicate names, stale revisions, and missing records to stable codes", async () => {
    const manager = service();
    await manager.create(createInput);
    expect(await captureFailure(manager.create(createInput)))
      .toMatchObject({ code: "TASK_TEMPLATE_NAME_CONFLICT" });
    expect(await captureFailure(manager.update({
      description: "Stale",
      display_name: "Stale",
      draft: { kind: "motion", prompt: "Stale" },
      expected_revision: 1,
      task_display_title: "Stale",
      task_template_id: templateA,
    }))).toMatchObject({ code: "TASK_TEMPLATE_CONFLICT" });
    expect(await captureFailure(manager.remove({ expected_revision: 0, task_template_id: templateB })))
      .toMatchObject({ code: "TASK_TEMPLATE_NOT_FOUND" });
  });

  it("permits the same normalized display name in another project", async () => {
    await projects.create({
      created_at: createdAt,
      display_name: "Autumn product",
      project_id: projectB,
      root_path: projectRootB,
      schema_version: 1,
      updated_at: createdAt,
    });
    const manager = service();
    await manager.create({ ...createInput, display_name: " Café " });
    await expect(manager.create({ ...createInput, display_name: "Cafe\u0301", project_id: projectB }))
      .resolves.toMatchObject({ project_id: projectB });
  });

  it("honors cancellation and closes invalid injected IDs without leaking them", async () => {
    const controller = new AbortController();
    controller.abort();
    const manager = service();
    expect(await captureFailure(manager.create(createInput, controller.signal)))
      .toMatchObject({ name: "AbortError" });
    nextIds = [];
    const failure = await captureFailure(manager.create(createInput));
    expect(failure).toMatchObject({ code: "TASK_TEMPLATE_STORAGE_UNAVAILABLE" });
    expect(String(failure)).not.toContain("invalid-template-id");
  });
});

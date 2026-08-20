import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TaskTemplateRecordV1 } from "@onepix/domain";
import {
  FsTaskTemplateRepository,
  type TaskTemplateUpdateRecordV1,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const PROJECT_A = `project_${"a".repeat(26)}` as TaskTemplateRecordV1["project_id"];
const PROJECT_B = `project_${"b".repeat(26)}` as TaskTemplateRecordV1["project_id"];
const TEMPLATE_A = `task_template_${"a".repeat(26)}` as TaskTemplateRecordV1["task_template_id"];
const TEMPLATE_B = `task_template_${"b".repeat(26)}` as TaskTemplateRecordV1["task_template_id"];
const CREATED_AT = "2026-08-19T00:00:00.000Z";
const UPDATED_AT = "2026-08-19T01:00:00.000Z";

function record(
  taskTemplateId = TEMPLATE_A,
  projectId = PROJECT_A,
  displayName = "春季发布",
): TaskTemplateRecordV1 {
  return {
    created_at: CREATED_AT,
    description: "可复用任务草稿",
    display_name: displayName,
    draft: { goal: "制作新品发布视频", kind: "agent" },
    project_id: projectId,
    revision: 0,
    schema_version: 1,
    task_display_title: "春季发布任务",
    task_template_id: taskTemplateId,
    updated_at: CREATED_AT,
  };
}

function replacement(displayName = "春季发布 2026"): TaskTemplateUpdateRecordV1 {
  return {
    description: "更新后的任务草稿",
    display_name: displayName,
    draft: { kind: "motion", prompt: "镜头缓慢推进" },
    schema_version: 1,
    task_display_title: "春季发布任务 2026",
    updated_at: UPDATED_AT,
  };
}

async function captureFailure(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation;
  } catch (error) {
    return error;
  }
  throw new Error("Expected operation to fail");
}

function expectFailure(error: unknown, code: string): void {
  expect(error).toMatchObject({ code, retryable: false });
  expect(String(error)).not.toContain("春季发布");
  expect(String(error)).not.toContain("task_template_");
}

describe("FsTaskTemplateRepository", () => {
  let data = "";
  let repositoryRoot = "";

  beforeEach(async () => {
    data = await realpath(await mkdtemp(join(tmpdir(), "onepix-task-templates-")));
    repositoryRoot = join(data, "task-templates");
  });

  afterEach(async () => {
    await rm(data, { force: true, recursive: true });
  });

  it("returns an empty frozen list before the storage root exists", async () => {
    const repository = new FsTaskTemplateRepository(repositoryRoot);

    const listed = await repository.list();

    expect(listed).toEqual([]);
    expect(Object.isFrozen(listed)).toBe(true);
  });

  it("round-trips sorted records, filters by project, and writes a private index", async () => {
    const repository = new FsTaskTemplateRepository(repositoryRoot);
    const second = await repository.create(record(TEMPLATE_B, PROJECT_B, "第二个"));
    const first = await repository.create(record());

    expect(await repository.get(TEMPLATE_A)).toEqual(first);
    expect((await repository.list()).map(({ task_template_id }) => task_template_id))
      .toEqual([TEMPLATE_A, TEMPLATE_B]);
    expect(await repository.list(PROJECT_A)).toEqual([first]);
    expect(await repository.list(PROJECT_B)).toEqual([second]);
    expect((await stat(join(repositoryRoot, "task-templates.json"))).mode & 0o777)
      .toBe(0o600);
    expect(Object.isFrozen(first)).toBe(true);
  });

  it("rejects canonically equal names within one project but permits another project", async () => {
    const repository = new FsTaskTemplateRepository(repositoryRoot);
    const first = await repository.create(record(TEMPLATE_A, PROJECT_A, " Café "));

    expectFailure(await captureFailure(repository.create(
      record(TEMPLATE_B, PROJECT_A, "Cafe\u0301"),
    )), "TASK_TEMPLATE_NAME_CONFLICT");
    await expect(repository.create(record(TEMPLATE_B, PROJECT_B, "Cafe\u0301")))
      .resolves.toMatchObject({ project_id: PROJECT_B });
    await expect(repository.get(TEMPLATE_A)).resolves.toEqual(first);
  });

  it("updates exactly one revision while preserving identity and project", async () => {
    const repository = new FsTaskTemplateRepository(repositoryRoot);
    const current = await repository.create(record());

    const updated = await repository.update(TEMPLATE_A, 0, replacement());

    expect(updated).toEqual({
      ...current,
      ...replacement(),
      revision: 1,
    });
  });

  it("rejects stale update and remove without changing the record", async () => {
    const repository = new FsTaskTemplateRepository(repositoryRoot);
    const current = await repository.create(record());

    expectFailure(
      await captureFailure(repository.update(TEMPLATE_A, 1, replacement())),
      "TASK_TEMPLATE_CONFLICT",
    );
    expectFailure(
      await captureFailure(repository.remove(TEMPLATE_A, 1)),
      "TASK_TEMPLATE_CONFLICT",
    );
    await expect(repository.get(TEMPLATE_A)).resolves.toEqual(current);
  });

  it("removes a matching revision and reports a missing record without mutation", async () => {
    const repository = new FsTaskTemplateRepository(repositoryRoot);
    await repository.create(record());

    await expect(repository.remove(TEMPLATE_A, 0)).resolves.toBe(true);
    await expect(repository.remove(TEMPLATE_A, 0)).resolves.toBe(false);
    await expect(repository.get(TEMPLATE_A)).resolves.toBeUndefined();
  });

  it("serializes concurrent creates from repository instances sharing a root", async () => {
    const first = new FsTaskTemplateRepository(repositoryRoot);
    const second = new FsTaskTemplateRepository(repositoryRoot);

    await Promise.all([
      first.create(record()),
      second.create(record(TEMPLATE_B, PROJECT_B, "第二个")),
    ]);

    expect((await first.list()).map(({ task_template_id }) => task_template_id))
      .toEqual([TEMPLATE_A, TEMPLATE_B]);
  });

  it("rejects malformed and duplicate-key indexes without leaking data", async () => {
    const repository = new FsTaskTemplateRepository(repositoryRoot);
    await repository.create(record());
    const indexPath = join(repositoryRoot, "task-templates.json");
    await writeFile(
      indexPath,
      '{"templates":[],"version":"1.0","version":"provider-secret"}\n',
      "utf8",
    );

    const error = await captureFailure(repository.list());
    expectFailure(error, "TASK_TEMPLATE_STORAGE_UNAVAILABLE");
    expect(String(error)).not.toContain("provider-secret");
    expect(String(error)).not.toContain(repositoryRoot);
    expect(await readFile(indexPath, "utf8")).toContain("provider-secret");
  });
});

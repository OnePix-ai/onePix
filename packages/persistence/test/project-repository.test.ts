import {
  chmod,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import {
  FsProjectRepository,
  type ProjectRecordV1,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fsAudit = vi.hoisted(() => ({
  beforeRealpath: undefined as ((path: string) => Promise<void> | void) | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    realpath: async (...args: Parameters<typeof actual.realpath>) => {
      await fsAudit.beforeRealpath?.(String(args[0]));
      return actual.realpath(...args);
    },
  };
});

const PROJECT_A = "project_01k00000000000000000000000";
const PROJECT_B = "project_01k00000000000000000000001";
const CREATED_AT = "2026-08-12T09:00:00.000Z";
const UPDATED_AT = "2026-08-12T10:00:00.000Z";

function project(
  projectId: string,
  rootPath: string,
  displayName = "春季新品",
): ProjectRecordV1 {
  return {
    created_at: CREATED_AT,
    display_name: displayName,
    project_id: projectId as ProjectRecordV1["project_id"],
    root_path: rootPath,
    schema_version: 1,
    updated_at: CREATED_AT,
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

function expectStorageFailure(error: unknown, ...forbidden: string[]): void {
  expect(error).toMatchObject({
    code: "STORAGE_FAILED",
    message: "Storage operation failed",
    name: "StorageFailure",
    retryable: false,
  });
  for (const value of forbidden) expect(String(error)).not.toContain(value);
}

function expectNameConflict(error: unknown, ...forbidden: string[]): void {
  expect(error).toMatchObject({
    code: "PROJECT_NAME_CONFLICT",
    message: "Project name conflicts with an existing project",
    name: "ProjectNameConflict",
    retryable: false,
  });
  for (const value of forbidden) expect(String(error)).not.toContain(value);
}

async function withProcessPlatform<T>(
  platform: NodeJS.Platform,
  operation: () => Promise<T>,
): Promise<T> {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  if (descriptor === undefined) throw new Error("process.platform descriptor is unavailable");
  Object.defineProperty(process, "platform", { ...descriptor, value: platform });
  try {
    return await operation();
  } finally {
    Object.defineProperty(process, "platform", descriptor);
  }
}

describe("FsProjectRepository", () => {
  let data = "";
  let rootA = "";
  let rootB = "";
  let rootC = "";

  beforeEach(async () => {
    fsAudit.beforeRealpath = undefined;
    data = await realpath(await mkdtemp(join(tmpdir(), "onepix-project-data-")));
    rootA = await realpath(await mkdtemp(join(tmpdir(), "onepix-project-root-a-")));
    rootB = await realpath(await mkdtemp(join(tmpdir(), "onepix-project-root-b-")));
    rootC = await realpath(await mkdtemp(join(tmpdir(), "onepix-project-root-c-")));
  });

  afterEach(async () => {
    await chmod(data, 0o700).catch(() => undefined);
    await chmod(rootA, 0o700).catch(() => undefined);
    await chmod(rootB, 0o700).catch(() => undefined);
    await chmod(rootC, 0o700).catch(() => undefined);
    await rm(data, { force: true, recursive: true });
    await rm(rootA, { force: true, recursive: true });
    await rm(rootB, { force: true, recursive: true });
    await rm(rootC, { force: true, recursive: true });
  });

  it("round-trips sorted records and advances revisions for rename and relocate", async () => {
    const repository = new FsProjectRepository(join(data, "projects"));

    const second = await repository.create(project(PROJECT_B, rootB, "第二个"));
    const first = await repository.create(project(PROJECT_A, rootA));
    const renamed = await repository.rename(PROJECT_A, "春季新品 2026", 0, UPDATED_AT);
    const relocated = await repository.relocate(PROJECT_B, rootC, 0, UPDATED_AT);

    expect(first).toMatchObject({ project_id: PROJECT_A, revision: 0 });
    expect(second).toMatchObject({ project_id: PROJECT_B, revision: 0 });
    expect(renamed).toEqual({
      ...first,
      display_name: "春季新品 2026",
      revision: 1,
      updated_at: UPDATED_AT,
    });
    expect(relocated).toEqual({
      ...second,
      revision: 1,
      root_path: rootC,
      updated_at: UPDATED_AT,
    });
    expect((await repository.list()).map(({ project_id }) => project_id)).toEqual([
      PROJECT_A,
      PROJECT_B,
    ]);
    expect(await repository.get(PROJECT_A)).toEqual(renamed);
    expect((await stat(join(data, "projects", "projects.json"))).mode & 0o777).toBe(0o600);
  });

  it("normalizes roots and rejects duplicate project ids and canonical roots", async () => {
    const repository = new FsProjectRepository(join(data, "projects"));
    const created = await repository.create(project(PROJECT_A, `${rootA}/.`));

    expect(created.root_path).toBe(rootA);
    expectStorageFailure(
      await captureFailure(repository.create(project(PROJECT_A, rootB, "另一个"))),
      rootB,
    );
    expectStorageFailure(
      await captureFailure(repository.create(project(PROJECT_B, `${rootA}/`, "另一个"))),
      rootA,
    );
    expect(await repository.list()).toEqual([created]);
  });

  it("rejects relative project roots before repository mutation", async () => {
    const repositoryRoot = join(data, "projects");
    const repository = new FsProjectRepository(repositoryRoot);

    expectStorageFailure(await captureFailure(repository.create(
      project(PROJECT_A, "relative/project-root"),
    )));
    await expect(stat(repositoryRoot)).rejects.toMatchObject({ code: "ENOENT" });

    const current = await repository.create(project(PROJECT_A, rootA));
    expectStorageFailure(await captureFailure(repository.relocate(
      PROJECT_A,
      "relative/relocated-root",
      0,
      UPDATED_AT,
    )));
    expect(await repository.get(PROJECT_A)).toEqual(current);
  });

  it("rejects canonically equal names on create and rename without changing records", async () => {
    const repository = new FsProjectRepository(join(data, "projects"));
    const composed = await repository.create(project(PROJECT_A, rootA, " Caf\u00e9 "));
    const second = await repository.create(project(PROJECT_B, rootB, "第二个"));

    expectNameConflict(
      await captureFailure(repository.create({
        ...project("project_01k00000000000000000000002", rootC, "Cafe\u0301"),
      })),
      "Caf\u00e9",
      "Cafe\u0301",
      rootA,
    );
    expectNameConflict(
      await captureFailure(repository.rename(PROJECT_B, "  Cafe\u0301  ", 0, UPDATED_AT)),
      "Caf\u00e9",
      "Cafe\u0301",
      rootA,
      rootB,
    );
    expect(await repository.get(PROJECT_A)).toEqual(composed);
    expect(await repository.get(PROJECT_B)).toEqual(second);
  });

  it("enforces optimistic revision guards without changing persisted records", async () => {
    const repository = new FsProjectRepository(join(data, "projects"));
    const current = await repository.create(project(PROJECT_A, rootA));

    expectStorageFailure(
      await captureFailure(repository.rename(PROJECT_A, "过期重命名", 1, UPDATED_AT)),
    );
    expectStorageFailure(
      await captureFailure(repository.relocate(PROJECT_A, rootB, 1, UPDATED_AT)),
    );
    expectStorageFailure(await captureFailure(repository.remove(PROJECT_A, 1)));
    expect(await repository.get(PROJECT_A)).toEqual(current);
  });

  it("rejects invalid revision values without changing persisted records", async () => {
    const repository = new FsProjectRepository(join(data, "projects"));
    const current = await repository.create(project(PROJECT_A, rootA));

    for (const revision of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expectStorageFailure(await captureFailure(repository.rename(
        PROJECT_A,
        "无效修订",
        revision,
        UPDATED_AT,
      )));
      expectStorageFailure(await captureFailure(repository.relocate(
        PROJECT_A,
        rootB,
        revision,
        UPDATED_AT,
      )));
      expectStorageFailure(await captureFailure(repository.remove(PROJECT_A, revision)));
    }
    expect(await repository.get(PROJECT_A)).toEqual(current);
  });

  it("serializes mutations across repository instances for the same root", async () => {
    const repositoryRoot = join(data, "projects");
    const first = new FsProjectRepository(repositoryRoot);
    const second = new FsProjectRepository(repositoryRoot);

    await Promise.all([
      first.create(project(PROJECT_A, rootA)),
      second.create(project(PROJECT_B, rootB, "第二个")),
    ]);

    expect((await first.list()).map(({ project_id }) => project_id)).toEqual([
      PROJECT_A,
      PROJECT_B,
    ]);
  });

  it("serializes Windows-equivalent repository-root casing through one lock key", async () => {
    await withProcessPlatform("win32", async () => {
      const first = new FsProjectRepository(join(data, "ProjectIndex"));
      const second = new FsProjectRepository(join(data, "projectindex"));
      let releaseFirst: () => void = () => undefined;
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let signalFirstReached: () => void = () => undefined;
      const firstReached = new Promise<void>((resolve) => {
        signalFirstReached = resolve;
      });
      let secondEntered = false;
      fsAudit.beforeRealpath = (path) => {
        if (path === rootA) {
          signalFirstReached();
          return firstGate;
        }
        if (path === rootB) secondEntered = true;
        return undefined;
      };

      const firstCreate = first.create(project(PROJECT_A, rootA));
      await firstReached;
      const secondCreate = second.create(project(PROJECT_B, rootB, "第二个"));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(secondEntered).toBe(false);
      fsAudit.beforeRealpath = undefined;
      releaseFirst();
      await Promise.all([firstCreate, secondCreate]);
    });
  });

  it("rejects revision overflow without changing the persisted index", async () => {
    const repositoryRoot = join(data, "projects");
    const repository = new FsProjectRepository(repositoryRoot);
    await repository.create(project(PROJECT_A, rootA));
    const indexPath = join(repositoryRoot, "projects.json");
    const index = JSON.parse(await readFile(indexPath, "utf8")) as {
      projects: Array<Record<string, unknown>>;
    };
    index.projects[0]!.revision = Number.MAX_SAFE_INTEGER;
    await writeFile(indexPath, `${JSON.stringify(index)}\n`, "utf8");
    const before = await readFile(indexPath);

    expectStorageFailure(await captureFailure(repository.rename(
      PROJECT_A,
      "不会写入",
      Number.MAX_SAFE_INTEGER,
      UPDATED_AT,
    )));
    expect(await readFile(indexPath)).toEqual(before);
  });

  it("removing a project preserves every user file", async () => {
    await writeFile(join(rootA, "keep.txt"), "keep", "utf8");
    const repository = new FsProjectRepository(join(data, "projects"));
    await repository.create(project(PROJECT_A, rootA));

    await expect(repository.remove(PROJECT_A, 0)).resolves.toBe(true);

    expect(await readFile(join(rootA, "keep.txt"), "utf8")).toBe("keep");
    await expect(repository.get(PROJECT_A)).resolves.toBeUndefined();
    await expect(repository.remove(PROJECT_A, 0)).resolves.toBe(false);
  });

  it("rejects malformed index JSON without leaking its contents or path", async () => {
    const repositoryRoot = join(data, "projects");
    const repository = new FsProjectRepository(repositoryRoot);
    await repository.create(project(PROJECT_A, rootA));
    await writeFile(
      join(repositoryRoot, "projects.json"),
      '{"projects":[],"version":"1.0","secret":"provider-secret"}\n',
      "utf8",
    );

    expectStorageFailure(
      await captureFailure(repository.list()),
      "provider-secret",
      repositoryRoot,
    );
  });

  it("rejects unknown nested project fields in the strict index", async () => {
    const repositoryRoot = join(data, "projects");
    const repository = new FsProjectRepository(repositoryRoot);
    const created = await repository.create(project(PROJECT_A, rootA));
    await writeFile(
      join(repositoryRoot, "projects.json"),
      `${JSON.stringify({
        projects: [{ ...created, unexpected: true }],
        version: "1.0",
      })}\n`,
      "utf8",
    );

    expectStorageFailure(await captureFailure(repository.list()), "unexpected");
  });

  it("returns frozen records and project arrays", async () => {
    const repository = new FsProjectRepository(join(data, "projects"));
    const created = await repository.create(project(PROJECT_A, rootA));
    const listed = await repository.list();
    const loaded = await repository.get(PROJECT_A);

    expect(Object.isFrozen(created)).toBe(true);
    expect(Object.isFrozen(listed)).toBe(true);
    expect(Object.isFrozen(listed[0])).toBe(true);
    expect(Object.isFrozen(loaded)).toBe(true);
  });
});

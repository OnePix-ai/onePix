import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FsDirectMediaTaskBindingPersistence } from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const BINDINGS_FILE = "direct-media-bindings.json";

describe("FsDirectMediaTaskBindingPersistence", () => {
  let tasksRoot = "";

  beforeEach(async () => {
    tasksRoot = await realpath(
      await mkdtemp(join(tmpdir(), "onepix-direct-media-bindings-")),
    );
  });

  afterEach(async () => {
    await rm(tasksRoot, { force: true, recursive: true });
  });

  it("persists in the dedicated document without disturbing workflow bindings", async () => {
    const workflowPath = join(tasksRoot, "workflow-task-bindings.json");
    await writeFile(workflowPath, "workflow-owned\n", "utf8");
    const persistence = new FsDirectMediaTaskBindingPersistence(tasksRoot);

    await persistence.update(() => ({ bindings: [], schema_version: 1 }));

    await expect(persistence.load()).resolves.toEqual({
      bindings: [],
      schema_version: 1,
    });
    await expect(readFile(workflowPath, "utf8")).resolves.toBe("workflow-owned\n");
  });

  it("rejects duplicate JSON keys before a binding store can observe overwritten data", async () => {
    await writeFile(
      join(tasksRoot, BINDINGS_FILE),
      '{"bindings":[],"schema_version":0,"schema_version":1}\n',
      "utf8",
    );

    const failure = new FsDirectMediaTaskBindingPersistence(tasksRoot).load();

    await expect(failure).rejects.toMatchObject({ code: "STORAGE_FAILED" });
  });

  it("serializes updates across fresh instances without losing records", async () => {
    const rounds = Array.from({ length: 20 }, (_, index) => index);

    await Promise.all(rounds.map((index) =>
      new FsDirectMediaTaskBindingPersistence(tasksRoot).update((current) => {
        const document = current as { bindings?: number[] } | undefined;
        return {
          bindings: [...(document?.bindings ?? []), index],
          schema_version: 1,
        };
      })
    ));

    await expect(new FsDirectMediaTaskBindingPersistence(tasksRoot).load())
      .resolves.toEqual({ bindings: rounds, schema_version: 1 });
  });

  it("rejects symlink replacement without exposing outside content", async () => {
    const persistence = new FsDirectMediaTaskBindingPersistence(tasksRoot);
    await persistence.update(() => ({ bindings: [], schema_version: 1 }));
    const path = join(tasksRoot, BINDINGS_FILE);
    const outside = join(tasksRoot, "outside.json");
    await writeFile(outside, "provider-secret-content", "utf8");
    await rm(path);
    await symlink(outside, path, "file");

    const failure = persistence.load();

    await expect(failure).rejects.toMatchObject({ code: "STORAGE_FAILED" });
    await expect(failure).rejects.not.toThrow("provider-secret-content");
  });
});

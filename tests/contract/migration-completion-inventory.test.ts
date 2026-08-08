import { access, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// @ts-expect-error Added by this task.
import { validateCompletionInventory, verifyCompletionInventory } from "../../scripts/migration/completion-inventory.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const inventoryPath = resolve(repositoryRoot, "docs/migration/completion-inventory.json");

function resolveRepositoryPath(path: string): string {
  expect(isAbsolute(path)).toBe(false);
  const resolved = resolve(repositoryRoot, path);
  const fromRoot = relative(repositoryRoot, resolved);
  expect(fromRoot === ".." || fromRoot.startsWith("../") || isAbsolute(fromRoot)).toBe(false);
  return resolved;
}

describe("migration completion inventory", () => {
  it("validates the schema-1 M0-M9 capability inventory", async () => {
    const inventory = await verifyCompletionInventory(repositoryRoot, JSON.parse(await readFile(inventoryPath, "utf8")));
    const expectedMilestones = Array.from({ length: 10 }, (_, index) => `M${index}`);

    expect(inventory.schema_version).toBe(1);
    expect(inventory.milestones.map(({ id }: { id: string }) => id)).toEqual(expectedMilestones);
    expect(new Set(inventory.milestones.map(({ id }: { id: string }) => id)).size)
      .toBe(inventory.milestones.length);
    expect(new Set(inventory.milestones.flatMap(({ capabilities }: { capabilities: string[] }) => capabilities)).size)
      .toBe(inventory.milestones.flatMap(({ capabilities }: { capabilities: string[] }) => capabilities).length);

    for (const milestone of inventory.milestones) {
      expect(milestone.capabilities.length).toBeGreaterThan(0);
      expect(milestone.owners.length).toBeGreaterThan(0);
      expect(milestone.tests.length).toBeGreaterThan(0);
      expect(milestone.gates.length).toBeGreaterThan(0);
      await Promise.all([
        ...milestone.owners.map((path: string) => access(resolveRepositoryPath(path))),
        ...milestone.tests.map((path: string) => access(resolveRepositoryPath(path))),
      ]);
    }
  });

  it("rejects existing paths that are not canonical repository-relative paths", async () => {
    const inventory = JSON.parse(await readFile(inventoryPath, "utf8"));
    const absoluteExistingPath = repositoryRoot;
    const traversalExistingPath = "../migration-completion-decoupling/package.json";
    await access(absoluteExistingPath);
    await access(resolve(repositoryRoot, traversalExistingPath));

    const withAbsoluteOwner = structuredClone(inventory);
    withAbsoluteOwner.milestones[0].owners = [absoluteExistingPath];
    expect(() => validateCompletionInventory(withAbsoluteOwner)).toThrow(/canonical repository-relative/u);

    const withTraversalTest = structuredClone(inventory);
    withTraversalTest.milestones[0].tests = [traversalExistingPath];
    expect(() => validateCompletionInventory(withTraversalTest)).toThrow(/canonical repository-relative/u);
  });

  it("rejects an inventory path that physically escapes through an in-repository symlink", async (context) => {
    const inventory = JSON.parse(await readFile(inventoryPath, "utf8"));
    const symlinkName = ".migration-inventory-external-target";
    const symlinkPath = resolve(repositoryRoot, symlinkName);
    try {
      await symlink(tmpdir(), symlinkPath, "dir");
    } catch (error: unknown) {
      if (error && typeof error === "object" && "code" in error && (error.code === "EPERM" || error.code === "EACCES" || error.code === "ENOTSUP")) {
        context.skip();
        return;
      }
      throw error;
    }
    try {
      const escapingInventory = structuredClone(inventory);
      escapingInventory.milestones[0].owners = [symlinkName];
      await expect(verifyCompletionInventory(repositoryRoot, escapingInventory)).rejects.toThrow(/resolves outside/u);
    } finally {
      await rm(symlinkPath, { force: true });
    }
  });
});

import { access, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// @ts-expect-error Added by this task.
import { validateCompletionInventory } from "../../scripts/migration/completion-inventory.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const inventoryPath = resolve(repositoryRoot, "docs/migration/completion-inventory.json");

describe("migration completion inventory", () => {
  it("validates the schema-1 M0-M9 capability inventory", async () => {
    const inventory = validateCompletionInventory(JSON.parse(await readFile(inventoryPath, "utf8")));
    const expectedMilestones = Array.from({ length: 10 }, (_, index) => `M${index}`);

    expect(inventory.schema_version).toBe(1);
    expect(inventory.milestones.map(({ id }: { id: string }) => id)).toEqual(expectedMilestones);
    expect(new Set(inventory.milestones.map(({ id }: { id: string }) => id)).size)
      .toBe(inventory.milestones.length);
    expect(new Set(inventory.milestones.flatMap(({ capabilities }) => capabilities)).size)
      .toBe(inventory.milestones.flatMap(({ capabilities }) => capabilities).length);

    for (const milestone of inventory.milestones) {
      expect(milestone.capabilities.length).toBeGreaterThan(0);
      expect(milestone.owners.length).toBeGreaterThan(0);
      expect(milestone.tests.length).toBeGreaterThan(0);
      expect(milestone.gates.length).toBeGreaterThan(0);
      await Promise.all([
        ...milestone.owners.map((path) => access(resolve(repositoryRoot, path))),
        ...milestone.tests.map((path) => access(resolve(repositoryRoot, path))),
      ]);
    }
  });
});

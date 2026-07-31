import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const repositoryRoot = join(import.meta.dirname, "../..");
const inventoryPath = join(
  repositoryRoot,
  "reference/python/tests/fixtures/workflows/expected-inventory.json",
);

interface Inventory {
  readonly expected_count: number;
  readonly files: readonly { readonly path: string; readonly sha256: string }[];
}

describe("reviewed workflow assets", () => {
  it("contains exactly the frozen inventory as byte-identical committed source files", async () => {
    const inventory = JSON.parse(await readFile(inventoryPath, "utf8")) as Inventory;
    const manifest = JSON.parse(await readFile(
      join(repositoryRoot, "resources/workflows/manifest.json"),
      "utf8",
    )) as { readonly entries: readonly { readonly path: string; readonly sha256: string; readonly size: number }[] };

    expect(manifest.entries).toHaveLength(inventory.expected_count);
    expect(manifest.entries.map(({ path }) => path)).toEqual(
      inventory.files.map(({ path }) => relative("workflows", path)).sort(),
    );
    for (const entry of manifest.entries) {
      const bytes = await readFile(join(repositoryRoot, "resources/workflows/source", entry.path));
      expect(bytes.byteLength).toBe(entry.size);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(entry.sha256);
    }
  });

  it("rebuild checks are deterministic and do not need the Python sibling", async () => {
    const result = await run("pnpm", ["workflow:import:check"], { cwd: repositoryRoot });
    expect(result.stdout).toContain("29 reviewed workflow sources verified");
    const compiled = await run("pnpm", ["workflow:compile:check"], { cwd: repositoryRoot });
    expect(compiled.stdout).toContain("29 workflow catalog entries verified");
  });
});

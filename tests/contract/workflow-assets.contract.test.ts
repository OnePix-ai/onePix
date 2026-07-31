import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { verifyCommittedImport } from "../../scripts/import-workflows.mjs";
import { readVerifiedFile, requireVerifiedDirectory } from "../../scripts/workflow-file-guard.mjs";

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

  it("stores each strict RunningHub identity in an internal compiled asset, never the safe catalog", async () => {
    const files = await readdir(join(repositoryRoot, "resources/workflows/compiled/runninghub"));
    expect(files).toHaveLength(21);
    const asset = JSON.parse(await readFile(
      join(repositoryRoot, "resources/workflows/compiled/runninghub/image-flux.json"),
      "utf8",
    ));
    const catalog = await readFile(join(repositoryRoot, "resources/workflows/compiled/catalog.json"), "utf8");

    expect(asset).toMatchObject({
      kind: "runninghub-source",
      source: { source: "runninghub", workflow_id: "1983427617984585729" },
      workflow_id: "image-flux",
    });
    expect(catalog).not.toContain("1983427617984585729");
  });

  it("rejects symlinked check-mode roots before reads and leaves the fixture unchanged", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-workflow-check-"));
    const sourceRoot = join(root, "source");
    const target = join(root, "manifest-target.json");
    const inventoryPath = join(root, "inventory.json");
    await mkdir(sourceRoot);
    await writeFile(target, "{}\n");
    await writeFile(inventoryPath, JSON.stringify({ expected_count: 0, files: [], schema_version: 1 }));
    await symlink(target, join(root, "manifest.json"));
    const before = await readdir(root);

    await expect(verifyCommittedImport({ inventoryPath, sourceRoot, workflowsRoot: root })).rejects.toThrow("symlink");
    expect(await readdir(root)).toEqual(before);
    await expect(requireVerifiedDirectory(join(root, "manifest.json"), "manifest")).rejects.toThrow("symlink");
    await expect(readVerifiedFile(root, "manifest.json", "manifest")).rejects.toThrow("symlink");
  });
});

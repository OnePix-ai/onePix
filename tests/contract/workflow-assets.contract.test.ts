import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { verifyCommittedImport } from "../../scripts/import-workflows.mjs";
import { readVerifiedFile, requireVerifiedDirectory } from "../../scripts/workflow-file-guard.mjs";
import { resolve as resolveTypeScriptRelative } from "../../scripts/typescript-relative-loader.mjs";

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
  }, 30_000);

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

  it("limits TypeScript import fallback to relative repository-contained candidates", async () => {
    const parentURL = pathToFileURL(join(repositoryRoot, "scripts", "entry.mjs")).href;
    const original = new Error("original resolution failure");
    const calls: string[] = [];
    const resolved = await resolveTypeScriptRelative(
      "../packages/provider-adapters/src/workflow/contracts.js",
      { parentURL },
      async (specifier: string) => {
        calls.push(specifier);
        if (calls.length === 1) throw original;
        return { url: specifier };
      },
    );

    expect(resolved).toEqual({
      url: pathToFileURL(join(repositoryRoot, "packages/provider-adapters/src/workflow/contracts.ts")).href,
    });
    for (const specifier of ["zod", "node:fs", "/tmp/other.js", "https://example.test/other.js"]) {
      const rejected = new Error(`unresolved ${specifier}`);
      let attempts = 0;
      const nextResolve = async () => {
        attempts += 1;
        throw rejected;
      };
      await expect(resolveTypeScriptRelative(specifier, { parentURL }, nextResolve)).rejects.toBe(rejected);
      expect(attempts).toBe(1);
    }
    const outside = new Error("outside repository");
    let outsideAttempts = 0;
    await expect(resolveTypeScriptRelative("./other.js", {
      parentURL: pathToFileURL(join(tmpdir(), "outside.mjs")).href,
    }, async () => {
      outsideAttempts += 1;
      throw outside;
    })).rejects.toBe(outside);
    expect(outsideAttempts).toBe(1);
  });
});

import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { renameSync, symlinkSync } from "node:fs";
import { lstat, mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import {
  verifyCommittedImport,
  writeReviewedSources,
} from "../../scripts/import-workflows.mjs";
import * as workflowImporter from "../../scripts/import-workflows.mjs";
import { readVerifiedFile, requireVerifiedDirectory } from "../../scripts/workflow-file-guard.mjs";
import { resolve as resolveTypeScriptRelative } from "../../scripts/typescript-relative-loader.mjs";

const run = promisify(execFile);
const repositoryRoot = join(import.meta.dirname, "../..");
const inventoryPath = join(
  repositoryRoot,
  "tests/fixtures/compatibility/workflows/expected-inventory.json",
);

interface Inventory {
  readonly expected_count: number;
  readonly files: readonly { readonly path: string; readonly sha256: string }[];
}

type WorkflowWritePhase =
  | "before-manifest-publication"
  | "before-reviewed-file-open"
  | "before-source-publication"
  | "before-staging-write";

type SetWorkflowWriteHook = (
  hook: (event: { readonly path: string; readonly phase: WorkflowWritePhase }) => void | Promise<void>,
) => () => void;

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

describe("reviewed workflow assets", () => {
  it("contains exactly the frozen inventory as byte-identical committed source files", async () => {
    const inventory = JSON.parse(await readFile(inventoryPath, "utf8")) as Inventory;
    const sourceRoot = join(repositoryRoot, "resources/workflows/source");
    const workflowsRoot = join(repositoryRoot, "resources/workflows");
    const manifest = JSON.parse(await readFile(
      join(repositoryRoot, "resources/workflows/manifest.json"),
      "utf8",
    )) as { readonly entries: readonly { readonly path: string; readonly sha256: string; readonly size: number }[] };

    expect(manifest.entries).toHaveLength(inventory.expected_count);
    expect(manifest.entries.map(({ path }) => path)).toEqual(
      inventory.files.map(({ path }) => relative("workflows", path)).sort(),
    );
    for (const entry of manifest.entries) {
      const bytes = await readFile(join(sourceRoot, entry.path));
      expect(bytes.byteLength).toBe(entry.size);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(entry.sha256);
    }
    expect(await verifyCommittedImport({ inventoryPath, sourceRoot, workflowsRoot }))
      .toHaveLength(inventory.files.length);
  });

  it("requires an explicit reviewed upstream root before write mode can mutate output", async () => {
    const inventory = JSON.parse(await readFile(inventoryPath, "utf8")) as Inventory;

    await expect(writeReviewedSources({
      frozen: inventory.files,
      sourceRoot: join(repositoryRoot, "resources/workflows/source"),
      upstreamRoot: undefined,
      workflowsRoot: join(repositoryRoot, "resources/workflows"),
    })).rejects.toThrow(/explicit upstream root/iu);
  });

  it("copies an explicit reviewed source and emits a canonical verifiable manifest", async () => {
    const root = await mkdtemp(join(repositoryRoot, ".workflow-write-success-"));
    const workflowsRoot = join(root, "repository", "resources", "workflows");
    const sourceRoot = join(workflowsRoot, "source");
    const upstreamRoot = join(root, "reviewed");
    const inventoryPath = join(root, "inventory.json");
    const reviewedFiles = [
      {
        bytes: Buffer.from('{"kind":"runninghub","workflow_id":"fixture"}\n'),
        path: "runninghub/fixture.json",
      },
      {
        bytes: Buffer.from('{"kind":"selfhost","workflow_id":"fixture"}\n'),
        path: "selfhost/fixture.json",
      },
    ];
    const frozen = reviewedFiles.map(({ bytes, path }) => ({
      path: `workflows/${path}`,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    })).sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
    try {
      await mkdir(sourceRoot, { recursive: true });
      await Promise.all(reviewedFiles.map(async ({ bytes, path }) => {
        await mkdir(join(upstreamRoot, path, ".."), { recursive: true });
        await writeFile(join(upstreamRoot, path), bytes);
      }));
      await writeFile(inventoryPath, `${JSON.stringify({
        expected_count: frozen.length,
        files: frozen,
        schema_version: 1,
      })}\n`);

      const entries = await writeReviewedSources({ frozen, sourceRoot, upstreamRoot, workflowsRoot });

      expect(entries).toEqual(frozen.map(({ path, sha256 }) => {
        const relativePath = path.slice("workflows/".length);
        const bytes = reviewedFiles.find((entry) => entry.path === relativePath)?.bytes;
        if (bytes === undefined) throw new TypeError(`Missing reviewed fixture ${relativePath}`);
        return { path: relativePath, sha256, size: bytes.byteLength };
      }));
      for (const { bytes, path } of reviewedFiles) {
        expect(await readFile(join(sourceRoot, path))).toEqual(bytes);
      }
      const canonicalManifest = `${JSON.stringify({
        entries: [...entries].sort((left, right) =>
          Buffer.compare(Buffer.from(left.path), Buffer.from(right.path))
        ),
        schema_version: 1,
      })}\n`;
      expect(await readFile(join(workflowsRoot, "manifest.json"), "utf8")).toBe(canonicalManifest);
      await expect(verifyCommittedImport({ inventoryPath, sourceRoot, workflowsRoot }))
        .resolves.toEqual(entries);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("rejects relative and repository-output reviewed roots", async () => {
    const root = await mkdtemp(join(repositoryRoot, ".workflow-write-root-"));
    const workflowsRoot = join(root, "repository", "resources", "workflows");
    const sourceRoot = join(workflowsRoot, "source");
    try {
      await mkdir(sourceRoot, { recursive: true });
      await expect(writeReviewedSources({
        frozen: [],
        sourceRoot,
        upstreamRoot: "reviewed/workflows",
        workflowsRoot,
      })).rejects.toThrow(/must be absolute/iu);
      await expect(writeReviewedSources({
        frozen: [],
        sourceRoot,
        upstreamRoot: sourceRoot,
        workflowsRoot,
      })).rejects.toThrow(/repository workflow output path/iu);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("rejects an upstream root reached through a symlinked path component", async () => {
    const root = await mkdtemp(join(repositoryRoot, ".workflow-write-test-"));
    const workflowsRoot = join(root, "repository", "resources", "workflows");
    const sourceRoot = join(workflowsRoot, "source");
    const reviewedParent = join(root, "reviewed-parent");
    const reviewedRoot = join(reviewedParent, "workflows");
    const linkedParent = join(root, "linked-parent");
    try {
      await mkdir(sourceRoot, { recursive: true });
      await mkdir(reviewedRoot, { recursive: true });
      await symlink(reviewedParent, linkedParent);

      await expect(writeReviewedSources({
        frozen: [],
        sourceRoot,
        upstreamRoot: join(linkedParent, "workflows"),
        workflowsRoot,
      })).rejects.toThrow(/symlink/iu);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("captures caller inputs before validation and never publishes through a replaced workflow root", async () => {
    const root = await mkdtemp(join(repositoryRoot, ".workflow-write-swap-"));
    const workflowsRoot = join(root, "repository", "resources", "workflows");
    const detachedRoot = join(root, "detached-workflows");
    const sourceRoot = join(workflowsRoot, "source");
    const upstreamRoot = join(root, "reviewed");
    const outsideRoot = join(root, "outside");
    const bytes = Buffer.from('{"workflow":"reviewed"}\n');
    let swapped = false;
    try {
      await mkdir(join(sourceRoot, "selfhost"), { recursive: true });
      await writeFile(join(sourceRoot, "selfhost", "fixture.json"), "old-original\n");
      await mkdir(join(upstreamRoot, "selfhost"), { recursive: true });
      await writeFile(join(upstreamRoot, "selfhost", "fixture.json"), bytes);
      await mkdir(join(outsideRoot, "source"), { recursive: true });

      const frozen = [{
        get path() {
          if (!swapped) {
            renameSync(workflowsRoot, detachedRoot);
            symlinkSync(outsideRoot, workflowsRoot, "dir");
            swapped = true;
          }
          return "workflows/selfhost/fixture.json";
        },
        sha256: createHash("sha256").update(bytes).digest("hex"),
      }];

      await expect(writeReviewedSources({ frozen, sourceRoot, upstreamRoot, workflowsRoot }))
        .rejects.toThrow(/changed|identity|symlink/iu);
      expect(await pathExists(join(outsideRoot, "manifest.json"))).toBe(false);
      expect(await readdir(outsideRoot)).toEqual(["source"]);
    } finally {
      if (swapped) {
        await rm(workflowsRoot, { force: true });
        await rename(detachedRoot, workflowsRoot);
      }
      await rm(root, { force: true, recursive: true });
    }
  });

  it("rejects workflow-root replacement at every post-validation publication boundary", async () => {
    const setHook = (workflowImporter as unknown as {
      readonly setWorkflowWriteHookForTest?: SetWorkflowWriteHook;
    }).setWorkflowWriteHookForTest;
    expect(setHook).toBeTypeOf("function");
    if (setHook === undefined) return;

    for (const phase of [
      "before-staging-write",
      "before-source-publication",
      "before-manifest-publication",
    ] as const) {
      const root = await mkdtemp(join(repositoryRoot, `.workflow-write-${phase}-`));
      const workflowsRoot = join(root, "repository", "resources", "workflows");
      const detachedRoot = join(root, "detached-workflows");
      const sourceRoot = join(workflowsRoot, "source");
      const upstreamRoot = join(root, "reviewed");
      const outsideRoot = join(root, "outside");
      const bytes = Buffer.from('{"workflow":"reviewed"}\n');
      let swapped = false;
      let restoreHook = () => {};
      try {
        await mkdir(join(sourceRoot, "selfhost"), { recursive: true });
        await writeFile(join(sourceRoot, "selfhost", "fixture.json"), "old-original\n");
        await mkdir(join(upstreamRoot, "selfhost"), { recursive: true });
        await writeFile(join(upstreamRoot, "selfhost", "fixture.json"), bytes);
        await mkdir(outsideRoot);
        restoreHook = setHook(async (event) => {
          if (!swapped && event.phase === phase) {
            await rename(workflowsRoot, detachedRoot);
            await symlink(outsideRoot, workflowsRoot, "dir");
            swapped = true;
          }
        });

        await expect(writeReviewedSources({
          frozen: [{
            path: "workflows/selfhost/fixture.json",
            sha256: createHash("sha256").update(bytes).digest("hex"),
          }],
          sourceRoot,
          upstreamRoot,
          workflowsRoot,
        })).rejects.toThrow(/changed|identity|symlink/iu);
        expect(await readdir(outsideRoot)).toEqual([]);
      } finally {
        restoreHook();
        if (swapped) {
          await rm(workflowsRoot, { force: true });
          await rename(detachedRoot, workflowsRoot);
        }
        await rm(root, { force: true, recursive: true });
      }
    }
  });

  it.each(["regular file", "symlink"])(
    "rejects reviewed source replacement with a %s between validation and open",
    async (replacementKind) => {
      const setHook = (workflowImporter as unknown as {
        readonly setWorkflowWriteHookForTest?: SetWorkflowWriteHook;
      }).setWorkflowWriteHookForTest;
      expect(setHook).toBeTypeOf("function");
      if (setHook === undefined) return;

      const root = await mkdtemp(join(repositoryRoot, ".workflow-read-swap-"));
      const workflowsRoot = join(root, "repository", "resources", "workflows");
      const sourceRoot = join(workflowsRoot, "source");
      const upstreamRoot = join(root, "reviewed");
      const reviewedPath = join(upstreamRoot, "selfhost", "fixture.json");
      const movedPath = join(upstreamRoot, "selfhost", "fixture-original.json");
      const alternatePath = join(upstreamRoot, "selfhost", "fixture-alternate.json");
      const bytes = Buffer.from('{"workflow":"reviewed"}\n');
      let replaced = false;
      let restoreHook = () => {};
      try {
        await mkdir(sourceRoot, { recursive: true });
        await mkdir(join(upstreamRoot, "selfhost"), { recursive: true });
        await writeFile(reviewedPath, bytes);
        if (replacementKind === "symlink") await writeFile(alternatePath, bytes);
        restoreHook = setHook(async (event) => {
          if (!replaced && event.phase === "before-reviewed-file-open") {
            await rename(reviewedPath, movedPath);
            if (replacementKind === "symlink") await symlink(alternatePath, reviewedPath);
            else await writeFile(reviewedPath, bytes);
            replaced = true;
          }
        });

        await expect(writeReviewedSources({
          frozen: [{
            path: "workflows/selfhost/fixture.json",
            sha256: createHash("sha256").update(bytes).digest("hex"),
          }],
          sourceRoot,
          upstreamRoot,
          workflowsRoot,
        })).rejects.toThrow(/changed|regular file|symlink/iu);
        expect(await pathExists(join(workflowsRoot, "manifest.json"))).toBe(false);
      } finally {
        restoreHook();
        await rm(root, { force: true, recursive: true });
      }
    },
  );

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

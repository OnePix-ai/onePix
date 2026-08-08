import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { readFrozenEntry, readFrozenManifest } from "../../scripts/compatibility/frozen-run.mjs";

const run = promisify(execFile);

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

describe("frozen compatibility fixtures", () => {
  const temporaryRoots: string[] = [];

  afterEach(async () => {
    await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
  });

  async function fixtureRoot(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "onepix-frozen-fixture-"));
    temporaryRoots.push(root);
    return root;
  }

  async function writeManifest(root: string, entries: readonly unknown[]): Promise<string> {
    const manifestPath = join(root, "manifest.json");
    await writeFile(manifestPath, `${JSON.stringify({ entries, schema_version: 1 })}\n`);
    return manifestPath;
  }

  it("accepts a fully indexed regular JSON fixture and freezes its decoded value", async () => {
    const root = await fixtureRoot();
    const contents = '{"sample":true}\n';
    await writeFile(join(root, "sample.json"), contents);
    const expectedHash = sha256(contents);
    const manifestPath = await writeManifest(root, [{ path: "sample.json", sha256: expectedHash }]);

    await expect(readFrozenManifest(root, manifestPath)).resolves.toMatchObject({
      schema_version: 1,
      entries: [{ path: "sample.json", sha256: expectedHash }],
    });
    const value = await readFrozenEntry(root, { path: "sample.json", sha256: expectedHash });
    expect(value).toEqual({ sample: true });
    expect(Object.isFrozen(value)).toBe(true);
  });

  it("rejects changed indexed bytes", async () => {
    const root = await fixtureRoot();
    const contents = '{"sample":true}\n';
    await writeFile(join(root, "sample.json"), contents);
    const manifestPath = await writeManifest(root, [{ path: "sample.json", sha256: sha256(contents) }]);

    await writeFile(join(root, "sample.json"), "tampered\n");
    await expect(readFrozenManifest(root, manifestPath)).rejects.toThrow(/digest/iu);
  });

  it("rejects traversal and duplicate manifest paths", async () => {
    const root = await fixtureRoot();
    const contents = '{"sample":true}\n';
    await writeFile(join(root, "sample.json"), contents);
    const digest = sha256(contents);

    await expect(readFrozenEntry(root, { path: "../sample.json", sha256: digest })).rejects.toThrow(/escaped root/iu);
    const manifestPath = await writeManifest(root, [
      { path: "sample.json", sha256: digest },
      { path: "sample.json", sha256: digest },
    ]);
    await expect(readFrozenManifest(root, manifestPath)).rejects.toThrow(/duplicate/iu);
  });

  it("rejects symlinks, unexpected manifest keys, and unindexed files", async () => {
    const root = await fixtureRoot();
    const contents = '{"sample":true}\n';
    await writeFile(join(root, "target.json"), contents);
    await symlink(join(root, "target.json"), join(root, "sample.json"));
    let manifestPath = await writeManifest(root, [{ path: "sample.json", sha256: sha256(contents) }]);
    await expect(readFrozenManifest(root, manifestPath)).rejects.toThrow(/regular file/iu);

    await rm(join(root, "sample.json"));
    await writeFile(join(root, "sample.json"), contents);
    manifestPath = await writeManifest(root, [{ path: "sample.json", sha256: sha256(contents), extra: true }]);
    await expect(readFrozenManifest(root, manifestPath)).rejects.toThrow(/fields differ/iu);

    await writeFile(join(root, "unindexed.json"), "{}\n");
    manifestPath = await writeManifest(root, [{ path: "sample.json", sha256: sha256(contents) }]);
    await expect(readFrozenManifest(root, manifestPath)).rejects.toThrow(/unindexed/iu);
  });

});

describe("migration characterization coverage", () => {
  it("maps every tracked Python characterization artifact to existing TypeScript coverage", async () => {
    const repositoryRoot = join(import.meta.dirname, "../..");
    const mapPath = join(repositoryRoot, "tests/fixtures/compatibility/coverage-map.json");
    const coverageMap = JSON.parse(await readFile(mapPath, "utf8")) as {
      readonly entries: readonly {
        readonly fixtures: readonly string[];
        readonly legacy_artifact: string;
        readonly replacement_tests: readonly string[];
      }[];
      readonly schema_version: number;
    };
    const tracked = (await run("git", ["ls-files", "reference/python"], { cwd: repositoryRoot })).stdout
      .split("\n")
      .filter((path) => path.endsWith(".py"))
      .sort();

    expect(coverageMap.schema_version).toBe(1);
    expect(coverageMap.entries.map((entry) => entry.legacy_artifact).sort()).toEqual(tracked);
    for (const entry of coverageMap.entries) {
      expect(Object.keys(entry).sort()).toEqual(["fixtures", "legacy_artifact", "replacement_tests"]);
      expect(entry.replacement_tests.length).toBeGreaterThan(0);
      expect(entry.fixtures.length).toBeGreaterThan(0);
      for (const replacement of entry.replacement_tests) {
        await expect(readFile(join(repositoryRoot, replacement), "utf8")).resolves.toBeTypeOf("string");
      }
      for (const fixture of entry.fixtures) {
        await expect(readFile(join(repositoryRoot, fixture))).resolves.toBeInstanceOf(Buffer);
      }
    }
  });
});

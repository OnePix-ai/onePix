import { createHash } from "node:crypto";
import { mkdirSync, renameSync } from "node:fs";
import { lstat, mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  readFrozenEntry,
  readFrozenEntrySnapshot,
  readFrozenManifest,
  setFrozenManifestPathHookForTest,
  setFrozenReadHookForTest,
} from "../../scripts/compatibility/frozen-run.mjs";
import {
  readCharacterizationCoverageMap,
  requiredCharacterizationMappings,
  verifyCharacterizationCoverageMap,
} from "../../scripts/compatibility/coverage-map.mjs";

type MapPathRejectsUrl = URL extends Parameters<typeof readCharacterizationCoverageMap>[1]
  ? never
  : true;
const mapPathRejectsUrl: MapPathRejectsUrl = true;
void mapPathRejectsUrl;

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
    const canonical = await realpath(root);
    temporaryRoots.push(canonical);
    return canonical;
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

  it("returns the verified entry bytes and decoded value from one frozen snapshot", async () => {
    const root = await fixtureRoot();
    const contents = '{\n  "sample": true\n}\n';
    await writeFile(join(root, "sample.json"), contents);

    const snapshot = await readFrozenEntrySnapshot(root, {
      path: "sample.json",
      sha256: sha256(contents),
    });

    expect(snapshot.bytes.equals(Buffer.from(contents))).toBe(true);
    expect(snapshot.value).toEqual({ sample: true });
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.value)).toBe(true);
    snapshot.bytes.fill(0);
    expect(snapshot.bytes.equals(Buffer.from(contents))).toBe(true);
    expect(snapshot.value).toEqual({ sample: true });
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

  it("does not follow an entry swapped to an external symlink between validation and open", async () => {
    const root = await fixtureRoot();
    const external = await fixtureRoot();
    const contents = '{"sample":true}\n';
    await writeFile(join(root, "sample.json"), contents);
    await writeFile(join(external, "outside.json"), '{"outside":true}\n');
    const reset = setFrozenReadHookForTest(async ({ label, path }) => {
      if (label === "Frozen entry") {
        await rm(path);
        await symlink(join(external, "outside.json"), path);
      }
    });

    await expect(readFrozenEntry(root, { path: "sample.json", sha256: sha256(contents) })).rejects.toThrow(/regular file|symlink/iu);
    reset();
  });

  it("does not follow a manifest swapped to an external symlink between validation and open", async () => {
    const root = await fixtureRoot();
    const external = await fixtureRoot();
    await writeFile(join(external, "outside.json"), '{"schema_version":1,"entries":[]}\n');
    const manifestPath = await writeManifest(root, []);
    const reset = setFrozenReadHookForTest(async ({ label, path }) => {
      if (label === "Frozen manifest") {
        await rm(path);
        await symlink(join(external, "outside.json"), path);
      }
    });

    await expect(readFrozenManifest(root, manifestPath)).rejects.toThrow(/regular file|symlink/iu);
    reset();
  });

  it("rejects an initially supplied external symlink to an in-root manifest", async () => {
    const root = await fixtureRoot();
    const external = await fixtureRoot();
    const manifestPath = await writeManifest(root, []);
    const externalLink = join(external, "manifest-link.json");
    await symlink(manifestPath, externalLink);

    await expect(readFrozenManifest(root, externalLink)).rejects.toThrow(/manifest.*regular file|manifest.*symlink|escaped root/iu);
  });

  it("rejects an external path swapped to an in-root manifest symlink before path containment", async () => {
    const root = await fixtureRoot();
    const external = await fixtureRoot();
    const manifestPath = await writeManifest(root, []);
    const suppliedPath = join(external, "supplied-manifest.json");
    await writeFile(suppliedPath, "{}\n");
    const reset = setFrozenManifestPathHookForTest(async () => {
      await rm(suppliedPath);
      await symlink(manifestPath, suppliedPath);
    });

    await expect(readFrozenManifest(root, suppliedPath)).rejects.toThrow(/escaped root/iu);
    reset();
  });

  it("rejects a frozen root reached through a symlinked path component", async () => {
    const root = await fixtureRoot();
    const external = await fixtureRoot();
    await writeManifest(root, []);
    const component = join(external, "root-link");
    await symlink(root, component);

    await expect(readFrozenManifest(component, join(component, "manifest.json"))).rejects.toThrow(/root.*canonical/iu);
  });

  it("rejects oversized manifests and entries before decoding them", async () => {
    const root = await fixtureRoot();
    const oversizedManifest = join(root, "manifest.json");
    await writeFile(oversizedManifest, `{"schema_version":1,"entries":[],"padding":"${"x".repeat(65 * 1024)}"}`);
    await expect(readFrozenManifest(root, oversizedManifest)).rejects.toThrow(/too large/iu);

    const contents = `{"payload":"${"x".repeat(1025 * 1024)}"}`;
    await writeFile(join(root, "sample.json"), contents);
    const manifestPath = await writeManifest(root, [{ path: "sample.json", sha256: sha256(contents) }]);
    await expect(readFrozenManifest(root, manifestPath)).rejects.toThrow(/too large/iu);
  });

  it("rejects excessive nesting and indexed file counts", async () => {
    const root = await fixtureRoot();
    let directory = root;
    for (let index = 0; index < 9; index += 1) {
      directory = join(directory, `level-${index}`);
      await mkdir(directory);
    }
    await writeFile(join(directory, "sample.json"), "{}\n");
    await expect(readFrozenManifest(root, await writeManifest(root, []))).rejects.toThrow(/depth/iu);

    const countedRoot = await fixtureRoot();
    const entries = [];
    for (let index = 0; index < 65; index += 1) {
      const path = `sample-${index}.json`;
      await writeFile(join(countedRoot, path), "{}\n");
      entries.push({ path, sha256: sha256("{}\n") });
    }
    await expect(readFrozenManifest(countedRoot, await writeManifest(countedRoot, entries))).rejects.toThrow(/count/iu);
  });

  it("rejects duplicate JSON member names in manifests and entries", async () => {
    const root = await fixtureRoot();
    const manifestPath = join(root, "manifest.json");
    await writeFile(manifestPath, '{"schema_version":1,"schema_version":1,"entries":[]}\n');
    await expect(readFrozenManifest(root, manifestPath)).rejects.toThrow(/duplicate.*member/iu);

    const contents = '{"sample":true,"sample":false}\n';
    await writeFile(join(root, "sample.json"), contents);
    await writeManifest(root, [{ path: "sample.json", sha256: sha256(contents) }]);
    await expect(readFrozenEntry(root, { path: "sample.json", sha256: sha256(contents) })).rejects.toThrow(/duplicate.*member/iu);
  });

});

describe("migration characterization coverage", () => {
  const temporaryRoots: string[] = [];

  afterEach(async () => {
    await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
  });

  async function exactCoverageRepository(): Promise<{
    readonly map: { readonly entries: readonly {
      readonly fixtures: readonly string[];
      readonly legacy_artifact: string;
      readonly replacement_tests: readonly string[];
    }[]; readonly schema_version: number };
    readonly root: string;
  }> {
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-coverage-map-")));
    temporaryRoots.push(root);
    const map = JSON.parse(await readFile(
      join(import.meta.dirname, "../../tests/fixtures/compatibility/coverage-map.json"),
      "utf8",
    )) as {
      readonly entries: readonly {
        readonly fixtures: readonly string[];
        readonly legacy_artifact: string;
        readonly replacement_tests: readonly string[];
      }[];
      readonly schema_version: number;
    };
    const requiredFiles = new Set(map.entries.flatMap(({ fixtures, replacement_tests }) => [
      ...fixtures,
      ...replacement_tests,
    ]));
    for (const path of requiredFiles) {
      const absolute = join(root, path);
      await mkdir(dirname(absolute), { recursive: true });
      await writeFile(absolute, "fixture\n");
    }
    return { map, root };
  }

  it("keeps frozen coverage after every mapped legacy artifact is removed", async () => {
    const repositoryRoot = join(import.meta.dirname, "../..");
    const mapPath = join(repositoryRoot, "tests/fixtures/compatibility/coverage-map.json");
    const coverageMap = await readCharacterizationCoverageMap(repositoryRoot, mapPath);

    expect(coverageMap).toEqual(expect.objectContaining({ entries: expect.any(Array), schema_version: 1 }));
    expect(coverageMap.entries.map(({ legacy_artifact }) => legacy_artifact)).toEqual(
      requiredCharacterizationMappings.map(([legacy]) => legacy),
    );
    for (const { legacy_artifact } of coverageMap.entries) {
      await expect(lstat(join(repositoryRoot, legacy_artifact))).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("rejects malformed and unrelated coverage mappings", async () => {
    const repositoryRoot = join(import.meta.dirname, "../..");
    const valid = JSON.parse(await readFile(
      join(repositoryRoot, "tests/fixtures/compatibility/coverage-map.json"),
      "utf8",
    )) as { entries: Array<{ fixtures: string[]; legacy_artifact: string; replacement_tests: string[] }>; schema_version: number };
    const cases = [
      { ...valid, extra: true },
      { ...valid, entries: [{ ...valid.entries[0]!, fixtures: ["../../../../etc/passwd"] }, ...valid.entries.slice(1)] },
      { ...valid, entries: [{ ...valid.entries[0]!, replacement_tests: ["package.json"] }, ...valid.entries.slice(1)] },
      { ...valid, entries: [{ ...valid.entries[0]!, replacement_tests: ["tests/unit/not-required.test.ts"] }, ...valid.entries.slice(1)] },
      { ...valid, entries: [{ ...valid.entries[0]!, fixtures: ["tests/fixtures/compatibility/scenarios.json"] }, ...valid.entries.slice(1)] },
    ];
    for (const value of cases) {
      await expect(verifyCharacterizationCoverageMap(repositoryRoot, value)).rejects.toThrow();
    }
  });

  it("rejects a legacy path whose missing component is reached through an ancestor symlink", async () => {
    const { map, root } = await exactCoverageRepository();
    const external = await realpath(await mkdtemp(join(tmpdir(), "onepix-coverage-external-")));
    temporaryRoots.push(external);
    await symlink(external, join(root, "reference"), "dir");

    await expect(verifyCharacterizationCoverageMap(root, map)).rejects.toThrow(/ancestor|symbolic|symlink/iu);
  });

  it("rejects a repository root supplied through a symlink", async () => {
    const { map, root } = await exactCoverageRepository();
    const linkRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-coverage-link-")));
    temporaryRoots.push(linkRoot);
    const repositoryLink = join(linkRoot, "repository");
    await symlink(root, repositoryLink, "dir");

    await expect(verifyCharacterizationCoverageMap(repositoryLink, map)).rejects.toThrow(/canonical|root|symbolic|symlink/iu);
  });

  it("rejects a final legacy path that is itself a symlink", async () => {
    const { map, root } = await exactCoverageRepository();
    const legacyPath = map.entries[0]!.legacy_artifact;
    const external = join(root, "external.py");
    await writeFile(external, "pass\n");
    await mkdir(dirname(join(root, legacyPath)), { recursive: true });
    await symlink(external, join(root, legacyPath));

    await expect(verifyCharacterizationCoverageMap(root, map)).rejects.toThrow(/symbolic|symlink/iu);
  });

  it("rejects a non-directory legacy path ancestor", async () => {
    const { map, root } = await exactCoverageRepository();
    await writeFile(join(root, "reference"), "not a directory\n");

    await expect(verifyCharacterizationCoverageMap(root, map)).rejects.toThrow(/ancestor.*directory/iu);
  });

  it("rejects repository root identity drift before accepting absence", async () => {
    const { map, root } = await exactCoverageRepository();
    const movedRoot = `${root}-moved`;
    temporaryRoots.push(movedRoot);
    let drifted = false;
    const driftingMap = {
      get entries() {
        if (!drifted) {
          renameSync(root, movedRoot);
          mkdirSync(root);
          drifted = true;
        }
        return map.entries;
      },
      schema_version: map.schema_version,
    };

    await expect(verifyCharacterizationCoverageMap(root, driftingMap)).rejects.toThrow(/identity.*changed/iu);
  });
});

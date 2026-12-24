import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, copyFile: vi.fn(actual.copyFile) };
});

const execFileAsync = promisify(execFile);
const roots: string[] = [];
const version = "0.1.0-rc.3";
const target = `${process.platform}-${process.arch}`;
const supportedTargets = ["darwin-x64", "darwin-arm64", "win32-x64"];
const nativeAssetNames = (releaseVersion: string) => process.platform === "darwin"
  ? [`onePix-${releaseVersion}-mac-${process.arch}-unsigned.dmg`, `onePix-${releaseVersion}-mac-${process.arch}-unsigned.zip`]
  : [`onePix-${releaseVersion}-win-x64-unsigned.exe`];
const assetNames = nativeAssetNames(version);
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function fixture(rootVersion = version, desktopVersion = rootVersion) {
  const repositoryRoot = await mkdtemp(join(tmpdir(), "onepix-rc-test-artifacts-"));
  roots.push(repositoryRoot);
  const releaseRoot = join(repositoryRoot, "release", "rc-test");
  await mkdir(join(repositoryRoot, "apps", "desktop"), { recursive: true });
  await mkdir(releaseRoot, { recursive: true });
  await writeFile(join(repositoryRoot, "package.json"), JSON.stringify({ name: "onepix", version: rootVersion }));
  await writeFile(join(repositoryRoot, "apps", "desktop", "package.json"), JSON.stringify({ name: "@onepix/desktop", version: desktopVersion }));
  await execFileAsync("git", ["init", "--quiet"], { cwd: repositoryRoot });
  await execFileAsync("git", ["add", "package.json", "apps/desktop/package.json"], { cwd: repositoryRoot });
  await execFileAsync("git", [
    "-c", "user.name=onePix test", "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgsign=false", "-c", `core.hooksPath=${join(repositoryRoot, ".git", "no-hooks")}`,
    "commit", "--quiet", "-m", "Fixture",
  ], { cwd: repositoryRoot });
  const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot });
  const installerNames = nativeAssetNames(rootVersion);
  for (const name of installerNames) await writeFile(join(releaseRoot, name), `installer bytes: ${name}\n`);
  // Electron's ordinary unpacked output and blockmaps are not upload subjects.
  await mkdir(join(releaseRoot, "unpacked"));
  await writeFile(join(releaseRoot, "unpacked", "private-state.txt"), "must not be staged");
  await writeFile(join(releaseRoot, `${installerNames[0]}.blockmap`), "blockmap");
  return { repositoryRoot, releaseRoot, sourceCommit: stdout.trim(), outputDirectory: join(releaseRoot, "installers") };
}

async function collect(repositoryRoot: string, requestedVersion = version, requestedTarget = target) {
  const { collectRcTestArtifacts } = await import("../../scripts/release/rc-test-artifacts.mjs");
  return collectRcTestArtifacts({ repositoryRoot, target: requestedTarget, version: requestedVersion });
}

afterEach(async () => {
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  vi.mocked(copyFile).mockReset().mockImplementation(actual.copyFile);
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe.skipIf(!supportedTargets.includes(target))("unsigned TEST installer artifacts", () => {
  it("stages only native installers and binds exact bytes to the real commit without release claims", async () => {
    const f = await fixture();
    await collect(f.repositoryRoot);

    expect((await readdir(f.outputDirectory)).sort()).toEqual([...assetNames, "BUILD-INFO.json", "SHA256SUMS.txt"].sort());
    const info = JSON.parse(await readFile(join(f.outputDirectory, "BUILD-INFO.json"), "utf8"));
    expect(info).toMatchObject({
      schema_version: 1, unsigned_test_package: true, developer_signed: false,
      notarized: false, source_commit: f.sourceCommit, version, target,
    });
    expect(Object.keys(info).sort()).toEqual([
      "assets", "developer_signed", "notarized", "schema_version", "source_commit", "target", "unsigned_test_package", "version",
    ]);
    expect(info.assets).toHaveLength(assetNames.length);
    for (const name of assetNames) {
      const bytes = await readFile(join(f.outputDirectory, name));
      expect(bytes).toEqual(await readFile(join(f.releaseRoot, name)));
      expect(info.assets).toContainEqual({ name, bytes: bytes.length, sha256: sha256(bytes) });
    }
    const sums = (await readFile(join(f.outputDirectory, "SHA256SUMS.txt"), "utf8")).trim().split("\n");
    expect(sums).toHaveLength(assetNames.length + 1);
    for (const name of [...assetNames, "BUILD-INFO.json"]) {
      expect(sums).toContain(`${sha256(await readFile(join(f.outputDirectory, name)))}  ${name}`);
    }
  });

  it("refuses missing native installers before creating an output", async () => {
    const f = await fixture();
    await rm(join(f.releaseRoot, assetNames[0]!));
    await expect(collect(f.repositoryRoot)).rejects.toThrow(/installer inventory/u);
    await expect(lstat(f.outputDirectory)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses extra installers from another target or version", async () => {
    const f = await fixture();
    await writeFile(join(f.releaseRoot, "onePix-0.1.0-rc.2-win-x64-unsigned.exe"), "extra installer");
    await expect(collect(f.repositoryRoot)).rejects.toThrow(/installer inventory/u);
    await expect(lstat(f.outputDirectory)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses installer symlinks", async () => {
    const f = await fixture();
    await rm(join(f.releaseRoot, assetNames[0]!));
    const external = join(f.repositoryRoot, "source-installer");
    await writeFile(external, "linked installer");
    await symlink(external, join(f.releaseRoot, assetNames[0]!));
    await expect(collect(f.repositoryRoot)).rejects.toThrow(/regular file|symlink/u);
    expect(await readFile(external, "utf8")).toBe("linked installer");
  });

  it("refuses zero-byte installers", async () => {
    const f = await fixture();
    await writeFile(join(f.releaseRoot, assetNames[0]!), "");
    await expect(collect(f.repositoryRoot)).rejects.toThrow(/empty|zero|regular file/u);
  });

  it.each(["0.1.0", "0.1.0-beta.1", "../0.1.0-rc.3"])("refuses non-RC or unsafe requested version %s", async requestedVersion => {
    const f = await fixture();
    await expect(collect(f.repositoryRoot, requestedVersion)).rejects.toThrow(/version|rc channel/iu);
    await expect(lstat(f.outputDirectory)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("requires both package versions to match", async () => {
    const f = await fixture(version, "0.1.0-rc.2");
    await expect(collect(f.repositoryRoot)).rejects.toThrow(/root and desktop versions differ/u);
  });

  it("requires the requested RC version to match both package versions", async () => {
    const f = await fixture();
    await expect(collect(f.repositoryRoot, "0.1.0-rc.4")).rejects.toThrow(/does not match requested/u);
  });

  it("refuses an existing output without modifying its contents", async () => {
    const f = await fixture();
    await mkdir(f.outputDirectory);
    await writeFile(join(f.outputDirectory, "keep.txt"), "previous output");
    await expect(collect(f.repositoryRoot)).rejects.toThrow(/exists|preexisting/u);
    expect(await readdir(f.outputDirectory)).toEqual(["keep.txt"]);
    expect(await readFile(join(f.outputDirectory, "keep.txt"), "utf8")).toBe("previous output");
  });

  it("refuses foreign hosts and unsupported Linux targets", async () => {
    const f = await fixture();
    const foreign = target === "darwin-arm64" ? "darwin-x64" : "darwin-arm64";
    await expect(collect(f.repositoryRoot, version, foreign)).rejects.toThrow(/host|target/u);
    await expect(collect(f.repositoryRoot, version, "linux-x64")).rejects.toThrow(/host|target/u);
  });

  it("refuses a symlinked release directory without writing into its target", async () => {
    const f = await fixture();
    const actual = join(f.repositoryRoot, "actual-release");
    await mkdir(actual);
    await rm(f.releaseRoot, { recursive: true });
    await symlink(actual, f.releaseRoot, process.platform === "win32" ? "junction" : "dir");
    await expect(collect(f.repositoryRoot)).rejects.toThrow(/symlink|physical directory/u);
    expect(await readdir(actual)).toEqual([]);
  });

  it("refuses source changes during copying before emitting completed metadata", async () => {
    const f = await fixture();
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(copyFile).mockImplementationOnce(async (source, destination, flags) => {
      await actual.copyFile(source, destination, flags);
      await writeFile(source, "changed source installer");
    });
    await expect(collect(f.repositoryRoot)).rejects.toThrow(/changed|digest|copy/u);
    await expect(lstat(join(f.outputDirectory, "BUILD-INFO.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(join(f.outputDirectory, "SHA256SUMS.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("detects copied bytes that differ from the source", async () => {
    const f = await fixture();
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(copyFile).mockImplementationOnce(async (source, destination, flags) => {
      await actual.copyFile(source, destination, flags);
      await writeFile(destination, "corrupt destination installer");
    });
    await expect(collect(f.repositoryRoot)).rejects.toThrow(/destination digest differs/u);
    await expect(lstat(join(f.outputDirectory, "SHA256SUMS.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("runs the documented CLI against the current working repository", async () => {
    const f = await fixture();
    const script = fileURLToPath(new URL("../../scripts/release/rc-test-artifacts.mjs", import.meta.url));
    const { stdout, stderr } = await execFileAsync(process.execPath, [script, "--target", target, "--version", version], {
      cwd: f.repositoryRoot,
    });
    expect(stderr).toBe("");
    expect(stdout).toBe(`RC_TEST_ARTIFACTS_PASS target=${target} version=${version} assets=${assetNames.length}\n`);
    expect(JSON.parse(await readFile(join(f.outputDirectory, "BUILD-INFO.json"), "utf8")).source_commit).toBe(f.sourceCommit);
  });

  it("stages stable-version unsigned installers when the stable channel is explicit", async () => {
    const stableVersion = "0.2.0";
    const f = await fixture(stableVersion);
    await expect(collect(f.repositoryRoot, stableVersion)).rejects.toThrow(/rc channel/u);
    const script = fileURLToPath(new URL("../../scripts/release/rc-test-artifacts.mjs", import.meta.url));
    const names = nativeAssetNames(stableVersion);
    const { stdout, stderr } = await execFileAsync(process.execPath, [
      script, "--target", target, "--version", stableVersion, "--channel", "stable",
    ], { cwd: f.repositoryRoot });

    expect(stderr).toBe("");
    expect(stdout).toBe(`STABLE_TEST_ARTIFACTS_PASS target=${target} version=${stableVersion} assets=${names.length}\n`);
    const info = JSON.parse(await readFile(join(f.outputDirectory, "BUILD-INFO.json"), "utf8"));
    expect(info).toMatchObject({
      source_commit: f.sourceCommit, version: stableVersion, target,
      unsigned_test_package: true, developer_signed: false, notarized: false,
    });
    expect(info.assets.map(({ name }: { name: string }) => name)).toEqual(names.sort());
    expect((await readFile(join(f.outputDirectory, "SHA256SUMS.txt"), "utf8")).trim().split("\n"))
      .toHaveLength(names.length + 1);
  });

  it("rejects an RC version on the explicit stable channel", async () => {
    const f = await fixture();
    const { collectRcTestArtifacts } = await import("../../scripts/release/rc-test-artifacts.mjs");
    await expect(collectRcTestArtifacts({
      repositoryRoot: f.repositoryRoot, version, target, channel: "stable",
    })).rejects.toThrow(/stable channel/u);
    await expect(lstat(f.outputDirectory)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error Executable package verifier intentionally has no declaration file.
import { validateProviderCoreExternalPackageFiles } from "../../scripts/verify-package.runtime.mjs";

const roots: string[] = [];
const frameworkEntries = [
  ["Electron Framework.framework", "Electron Framework", "file"],
  ["Electron Framework.framework", "Helpers", "directory"],
  ["Electron Framework.framework", "Libraries", "directory"],
  ["Electron Framework.framework", "Resources", "directory"],
  ["Mantle.framework", "Mantle", "file"],
  ["Mantle.framework", "Resources", "directory"],
  ["ReactiveObjC.framework", "ReactiveObjC", "file"],
  ["ReactiveObjC.framework", "Resources", "directory"],
  ["Squirrel.framework", "Squirrel", "file"],
  ["Squirrel.framework", "Resources", "directory"],
] as const;

async function fixture(architecture = "mac", appName = "onePix.app") {
  const root = await mkdtemp(join(tmpdir(), "onepix-package-framework-links-"));
  roots.push(root);
  const releaseRoot = join(root, "release");
  const appRoot = join(releaseRoot, architecture, appName);
  const frameworks = join(appRoot, "Contents", "Frameworks");
  const resources = join(appRoot, "Contents", "Resources");
  await mkdir(resources, { recursive: true });
  await writeFile(join(resources, "app.asar"), "archive bytes\n");
  for (const [framework, name, kind] of frameworkEntries) {
    const versionRoot = join(frameworks, framework, "Versions", "A");
    await mkdir(versionRoot, { recursive: true });
    if (kind === "file") await writeFile(join(versionRoot, name), `${name} bytes\n`);
    else await mkdir(join(versionRoot, name));
    await symlink(`Versions/Current/${name}`, join(frameworks, framework, name));
  }
  for (const framework of new Set(frameworkEntries.map(([name]) => name))) {
    await symlink("A", join(frameworks, framework, "Versions", "Current"));
  }
  return { root, releaseRoot, appRoot, frameworks, resources };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe("packaged macOS framework symlink guard", () => {
  it.each([
    ["mac", "app"], ["mac", "parent"], ["mac", "release"],
    ["mac-arm64", "app"], ["mac-arm64", "parent"], ["mac-arm64", "release"],
  ])("accepts the standard Electron links for %s scanned from its %s root", async (architecture, scan) => {
    const f = await fixture(architecture);
    const scanRoot = scan === "app" ? f.appRoot : scan === "parent" ? dirname(f.appRoot) : f.releaseRoot;
    await expect(validateProviderCoreExternalPackageFiles(scanRoot)).resolves.toBeUndefined();
  });

  it("does not allow framework-shaped links below an arbitrary app root", async () => {
    const f = await fixture("mac", "arbitrary.app");
    await expect(validateProviderCoreExternalPackageFiles(f.appRoot)).rejects.toThrow(/forbidden symbolic link/u);
  });

  it("rejects a framework alias redirected to arbitrary resources inside the app", async () => {
    const f = await fixture();
    const resourceAlias = join(f.frameworks, "Electron Framework.framework", "Resources");
    await rm(resourceAlias);
    await symlink("../../Resources", resourceAlias);
    await expect(validateProviderCoreExternalPackageFiles(f.appRoot)).rejects.toThrow(/Resources: forbidden symbolic link/u);
  });

  it("rejects an otherwise standard alias when its physical version directory escapes the app", async () => {
    const f = await fixture();
    const version = join(f.frameworks, "Electron Framework.framework", "Versions", "A");
    const external = join(f.root, "outside-version");
    await rename(version, external);
    await symlink(external, version);
    await expect(validateProviderCoreExternalPackageFiles(f.appRoot)).rejects.toThrow(/forbidden symbolic link/u);
    expect(await readFile(join(external, "Electron Framework"), "utf8")).toBe("Electron Framework bytes\n");
  });

  it("rejects symlinked version resources even when their destination stays inside the app", async () => {
    const f = await fixture();
    const resource = join(f.frameworks, "Electron Framework.framework", "Versions", "A", "Resources");
    await rm(resource, { recursive: true });
    await symlink(f.resources, resource);
    await expect(validateProviderCoreExternalPackageFiles(f.appRoot)).rejects.toThrow(/forbidden symbolic link/u);
  });

  it("rejects broken standard aliases", async () => {
    const f = await fixture();
    await rm(join(f.frameworks, "Electron Framework.framework", "Versions", "A", "Resources"), { recursive: true });
    await expect(validateProviderCoreExternalPackageFiles(f.appRoot)).rejects.toThrow(/Resources: forbidden symbolic link/u);
  });

  it("rejects cycles through the version selector", async () => {
    const f = await fixture();
    const versions = join(f.frameworks, "Electron Framework.framework", "Versions");
    await rm(join(versions, "A"), { recursive: true });
    await symlink("Current", join(versions, "A"));
    await expect(validateProviderCoreExternalPackageFiles(f.appRoot)).rejects.toThrow(/forbidden symbolic link/u);
  });

  it("rejects arbitrary resource links without traversing their destination", async () => {
    const f = await fixture();
    const external = join(f.root, "outside.txt");
    await writeFile(external, "outside bytes\n");
    await symlink(external, join(f.resources, "runtime-link"));
    await expect(validateProviderCoreExternalPackageFiles(f.appRoot)).rejects.toThrow(/runtime-link: forbidden symbolic link/u);
    expect(await readFile(external, "utf8")).toBe("outside bytes\n");
  });
});

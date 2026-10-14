import { chmod, lstat, mkdir, mkdtemp, readFile, readlink, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { prepareOnePixUserDataLayout } from "../src/main/onepix-user-data-bootstrap.js";

const roots: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

async function temporaryHome(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "onepix-home-"));
  roots.push(root);
  return realpath(root);
}

describe("prepareOnePixUserDataLayout", () => {
  it("starts with current state without reading or rewriting obsolete records and media", async () => {
    const home = await temporaryHome();
    const oldRoot = join(home, ".onepix");
    await mkdir(join(oldRoot, "config"), { recursive: true });
    await mkdir(join(oldRoot, "data", "agent"), { recursive: true });
    await mkdir(join(oldRoot, "data", "tasks", "old-task"), { recursive: true });
    const originals = [
      [join(oldRoot, "config", "providers.json"), "obsolete broken settings"],
      [join(oldRoot, "data", "agent", "old-state.json"), "obsolete broken task"],
      [join(oldRoot, "data", "tasks", "old-task", "result.mp4"), "original media"],
    ] as const;
    for (const [path, bytes] of originals) await writeFile(path, bytes);
    const layout = await prepareOnePixUserDataLayout(home);
    expect(layout.providersFile).toBe(join(oldRoot, "runtime-v1", "config", "providers.json"));
    expect(layout.agentRoot).toBe(join(oldRoot, "runtime-v1", "data", "agent"));
    expect(layout.tasksRoot).toBe(join(oldRoot, "runtime-v1", "data", "tasks"));
    for (const [path, bytes] of originals) expect(await readFile(path, "utf8")).toBe(bytes);
    await expect(readFile(layout.providersFile)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("creates the complete managed directory tree without configuration files", async () => {
    const home = await temporaryHome();
    const layout = await prepareOnePixUserDataLayout(home);

    for (const path of [
      layout.root,
      layout.configRoot,
      layout.backupsRoot,
      layout.dataRoot,
      layout.renderStylesRoot,
      layout.tasksRoot,
      layout.batchesRoot,
      layout.agentRoot,
      layout.projectsRoot,
      layout.workspaceRoot,
      layout.projectLeasesRoot,
      layout.cacheRoot,
      layout.mediaCacheRoot,
    ]) {
      expect((await lstat(path)).isDirectory()).toBe(true);
      if (process.platform !== "win32") {
        expect((await lstat(path)).mode & 0o077).toBe(0);
      }
    }
    await expect(lstat(layout.settingsFile)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(layout.providersFile)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(layout.credentialsFile)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("canonicalizes a redirected home parent without accepting a linked data root", async () => {
    if (process.platform === "win32") return;
    const container = await temporaryHome();
    const actual = join(container, "actual-home");
    const redirected = join(container, "redirected-home");
    await mkdir(actual, { mode: 0o700 });
    await symlink(actual, redirected, "dir");

    const layout = await prepareOnePixUserDataLayout(redirected);

    expect(layout.root).toBe(join(await realpath(actual), ".onepix"));
    expect(await readlink(redirected)).toBe(actual);
  });

  it("rejects a file or symbolic link at the protected root", async () => {
    const fileHome = await temporaryHome();
    await writeFile(join(fileHome, ".onepix"), "sentinel", { mode: 0o600 });
    await expect(prepareOnePixUserDataLayout(fileHome)).rejects.toThrow(
      "Unable to prepare onePix user data",
    );

    if (process.platform === "win32") return;
    const linkedHome = await temporaryHome();
    const target = await temporaryHome();
    await symlink(target, join(linkedHome, ".onepix"), "dir");
    await expect(prepareOnePixUserDataLayout(linkedHome)).rejects.toThrow(
      "Unable to prepare onePix user data",
    );
  });

  it("does not broaden permissions when called again", async () => {
    if (process.platform === "win32") return;
    const home = await temporaryHome();
    const first = await prepareOnePixUserDataLayout(home);
    await chmod(first.root, 0o700);

    const second = await prepareOnePixUserDataLayout(home);

    expect(second).toEqual(first);
    expect((await lstat(second.root)).mode & 0o777).toBe(0o700);
  });
});

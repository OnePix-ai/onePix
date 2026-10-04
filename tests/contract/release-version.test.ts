import { rename as renameFile } from "node:fs/promises";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  parseVersionArgs,
  readReleaseVersionState,
  writeReleaseVersion,
} from "../../scripts/release/version.mjs";

const roots: string[] = [];

async function createVersionFixture(
  rootVersion = "0.1.0",
  desktopVersion = rootVersion,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "onepix-release-version-"));
  roots.push(root);
  await mkdir(join(root, "apps", "desktop"), { recursive: true });
  await writeFile(join(root, "package.json"), `${JSON.stringify({
    name: "onepix",
    private: true,
    version: rootVersion,
  }, null, 2)}\n`);
  await writeFile(join(root, "apps", "desktop", "package.json"), `${JSON.stringify({
    name: "@onepix/desktop",
    private: true,
    version: desktopVersion,
  }, null, 2)}\n`);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, {
    force: true,
    recursive: true,
  })));
});

describe("release version command", () => {
  it("accepts the pnpm argument separator without treating it as input", () => {
    expect(parseVersionArgs(["--", "0.1.0", "stable", "--check"]))
      .toEqual({
        channel: "stable",
        mode: "--check",
        version: "0.1.0",
      });
  });

  it("requires root and desktop versions to be identical", async () => {
    const root = await createVersionFixture("0.1.0", "0.1.1");

    await expect(readReleaseVersionState({
      channel: "stable",
      repositoryRoot: root,
      version: "0.1.0",
    })).rejects.toThrow("root and desktop versions differ");
  });

  it.each([
    ["stable", "0.1.0-rc.1"],
    ["rc", "0.1.0"],
    ["stable", "01.0.0"],
    ["rc", "1.0.0-beta.1"],
  ] as const)("rejects %s version %s before writing", async (channel, version) => {
    const root = await createVersionFixture();
    const before = await readFile(join(root, "package.json"), "utf8");

    await expect(writeReleaseVersion({
      channel,
      repositoryRoot: root,
      version,
    }, {
      inspectClean: async () => true,
    })).rejects.toThrow();
    expect(await readFile(join(root, "package.json"), "utf8")).toBe(before);
  });

  it("refuses a dirty worktree before staging either package", async () => {
    const root = await createVersionFixture();

    await expect(writeReleaseVersion({
      channel: "rc",
      repositoryRoot: root,
      version: "0.2.0-rc.1",
    }, {
      inspectClean: async () => false,
    })).rejects.toThrow("clean worktree");
    expect(JSON.parse(await readFile(join(root, "package.json"), "utf8")).version)
      .toBe("0.1.0");
    expect(JSON.parse(await readFile(
      join(root, "apps", "desktop", "package.json"),
      "utf8",
    )).version).toBe("0.1.0");
  });

  it("updates exactly both version fields after validating both files", async () => {
    const root = await createVersionFixture();

    const result = await writeReleaseVersion({
      channel: "rc",
      repositoryRoot: root,
      version: "0.2.0-rc.1",
    }, {
      inspectClean: async () => true,
    });

    expect(result).toEqual({ channel: "rc", version: "0.2.0-rc.1" });
    expect(JSON.parse(await readFile(join(root, "package.json"), "utf8")))
      .toEqual({ name: "onepix", private: true, version: "0.2.0-rc.1" });
    expect(JSON.parse(await readFile(
      join(root, "apps", "desktop", "package.json"),
      "utf8",
    ))).toEqual({
      name: "@onepix/desktop",
      private: true,
      version: "0.2.0-rc.1",
    });
  });

  it("restores both originals when the second atomic replacement fails", async () => {
    const root = await createVersionFixture();
    const desktopPath = join(root, "apps", "desktop", "package.json");

    await expect(writeReleaseVersion({
      channel: "rc",
      repositoryRoot: root,
      version: "0.2.0-rc.1",
    }, {
      inspectClean: async () => true,
      rename: async (source, destination) => {
        if (
          destination === desktopPath &&
          basename(source).startsWith(".onepix-release-version-")
        ) {
          throw new Error("injected second replacement failure");
        }
        await renameFile(source, destination);
      },
    })).rejects.toThrow("injected second replacement failure");

    expect(JSON.parse(await readFile(join(root, "package.json"), "utf8")).version)
      .toBe("0.1.0");
    expect(JSON.parse(await readFile(desktopPath, "utf8")).version).toBe("0.1.0");
  });
});

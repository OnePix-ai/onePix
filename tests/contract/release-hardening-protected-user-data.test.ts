import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  assertProtectedUserDataUnchanged,
  snapshotProtectedUserData,
} from "../../scripts/quality/release-hardening/protected-user-data.mjs";

describe("ReleaseHardening protected onePix user data", () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) =>
      rm(root, { force: true, recursive: true })
    ));
  });

  async function fixture() {
    const owner = await realpath(await mkdtemp(join(
      tmpdir(),
      "onepix-protected-user-data-",
    )));
    roots.push(owner);
    const root = join(owner, ".onepix");
    for (const path of [
      root,
      join(root, "config"),
      join(root, "data"),
      join(root, "data", "tasks"),
      join(root, "cache"),
      join(root, "cache", "media"),
    ]) {
      await mkdir(path, { recursive: true });
      await chmod(path, 0o700);
    }
    const files = [
      ["config/settings.json", Buffer.from("{}\n")],
      ["config/providers.json", Buffer.from('{"profiles":[]}\n')],
      ["config/credentials.bin", Buffer.from([0, 1, 2, 255])],
      ["data/tasks/task-1.json", Buffer.from('{"id":"task-1"}\n')],
      ["cache/media/thumb.bin", Buffer.from("cached\n")],
    ] as const;
    for (const [relativePath, bytes] of files) {
      const path = join(root, relativePath);
      await writeFile(path, bytes);
      await chmod(path, 0o600);
    }
    return { owner, root };
  }

  it("produces one deterministic path-free manifest for the complete tree", async () => {
    const { root } = await fixture();
    const manifest = await snapshotProtectedUserData(root);

    expect(manifest).toEqual({
      entries: [
        { kind: "directory", mode: 448, path: "cache", sha256: null, size: 0 },
        { kind: "directory", mode: 448, path: "cache/media", sha256: null, size: 0 },
        { kind: "file", mode: 384, path: "cache/media/thumb.bin", sha256: "03d53903b575994945fe078f21bbecffec69898b85c61d895dd7e3f87118c626", size: 7 },
        { kind: "directory", mode: 448, path: "config", sha256: null, size: 0 },
        { kind: "file", mode: 384, path: "config/credentials.bin", sha256: "3d1f57c984978ef98a18378c8166c1cb8ede02c03eeb6aee7e2f121dfeee3e56", size: 4 },
        { kind: "file", mode: 384, path: "config/providers.json", sha256: "0c569064e09d1512589010ad35e7725ffa51476d047b1eaa666ae125d8a5e8ee", size: 16 },
        { kind: "file", mode: 384, path: "config/settings.json", sha256: "ca3d163bab055381827226140568f3bef7eaac187cebd76878e0b63e9e442356", size: 3 },
        { kind: "directory", mode: 448, path: "data", sha256: null, size: 0 },
        { kind: "directory", mode: 448, path: "data/tasks", sha256: null, size: 0 },
        { kind: "file", mode: 384, path: "data/tasks/task-1.json", sha256: "a7faca82ceee2eabba9a84bc956437c431c0a71020cee329e5b0b459d51394c8", size: 16 },
      ],
      schema_version: 1,
    });
    expect(Object.isFrozen(manifest)).toBe(true);
    expect(Object.isFrozen(manifest.entries)).toBe(true);
    expect(manifest.entries.every(Object.isFrozen)).toBe(true);
    expect(JSON.stringify(manifest)).not.toContain(root);
    expect(JSON.stringify(manifest)).not.toContain("profiles");
  });

  it("rejects links, oversized files, and mutation after a file is opened", async () => {
    const linked = await fixture();
    await symlink("settings.json", join(linked.root, "config", "linked.json"));
    await expect(snapshotProtectedUserData(linked.root)).rejects.toThrow(/link/iu);

    const oversized = await fixture();
    await writeFile(
      join(oversized.root, "data", "oversized.bin"),
      Buffer.alloc(16 * 1024 * 1024 + 1),
    );
    await expect(snapshotProtectedUserData(oversized.root)).rejects.toThrow(/size|large|bound/iu);

    const mutated = await fixture();
    let changed = false;
    await expect(snapshotProtectedUserData(mutated.root, {
      async afterFileOpened(relativePath) {
        if (!changed && relativePath === "config/settings.json") {
          changed = true;
          await writeFile(join(mutated.root, relativePath), "changed\n");
        }
      },
    })).rejects.toThrow(/changed|identity|mutation/iu);
  });

  it("requires exact closed manifests and detects every protected-tree change", async () => {
    const { root } = await fixture();
    const before = await snapshotProtectedUserData(root);
    expect(assertProtectedUserDataUnchanged(before, structuredClone(before))).toBe(true);

    const file = before.entries.find((entry) => entry.path === "config/settings.json")!;
    for (const replacement of [
      before.entries.filter((entry) => entry.path !== file.path),
      [...before.entries, { ...file, path: "config/extra.json" }]
        .sort((left, right) =>
          left.path < right.path ? -1 : left.path > right.path ? 1 : 0
        ),
      before.entries.map((entry) => entry.path === file.path ? { ...entry, sha256: "f".repeat(64) } : entry),
      before.entries.map((entry) => entry.path === file.path ? { ...entry, kind: "directory", sha256: null, size: 0 } : entry),
      before.entries.map((entry) => entry.path === file.path ? { ...entry, mode: 420 } : entry),
    ]) {
      expect(() => assertProtectedUserDataUnchanged(before, {
        entries: replacement,
        schema_version: 1,
      })).toThrow(/changed/iu);
    }
    expect(() => assertProtectedUserDataUnchanged(before, {
      entries: [...before.entries, { ...file }],
      schema_version: 1,
    })).toThrow(/duplicate|manifest/iu);
    expect(() => assertProtectedUserDataUnchanged(before, {
      entries: before.entries,
      root,
      schema_version: 1,
    })).toThrow(/manifest/iu);
  });
});

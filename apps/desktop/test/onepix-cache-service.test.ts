import { link, lstat, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { OnePixCacheService } from "../src/main/onepix-cache-service.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

async function fixture(confirm: boolean): Promise<{
  readonly cacheRoot: string;
  readonly configRoot: string;
  readonly service: OnePixCacheService;
}> {
  const root = await mkdtemp(join(tmpdir(), "onepix-cache-service-"));
  roots.push(root);
  const cacheRoot = join(root, "cache");
  const configRoot = join(root, "config");
  await mkdir(join(cacheRoot, "media"), { mode: 0o700, recursive: true });
  await mkdir(configRoot, { mode: 0o700 });
  return {
    cacheRoot,
    configRoot,
    service: new OnePixCacheService({
      cacheRoot,
      confirm: async () => confirm,
    }),
  };
}

describe("OnePixCacheService", () => {
  it("reports bounded cache usage without exposing paths", async () => {
    const { cacheRoot, service } = await fixture(false);
    await writeFile(join(cacheRoot, "media", "first.bin"), "1234");
    await writeFile(join(cacheRoot, "second.bin"), "12");

    await expect(service.status()).resolves.toEqual({ bytes: 6, entries: 3 });
  });

  it("cancels with zero deletion", async () => {
    const { cacheRoot, service } = await fixture(false);
    await writeFile(join(cacheRoot, "media", "first.bin"), "1234");

    await expect(service.clear()).resolves.toEqual({
      cleared: false,
      removed: { bytes: 0, entries: 0 },
    });
    expect(await readdir(join(cacheRoot, "media"))).toEqual(["first.bin"]);
  });

  it("deletes cache children only after confirmation", async () => {
    const { cacheRoot, configRoot, service } = await fixture(true);
    await writeFile(join(cacheRoot, "media", "first.bin"), "1234");
    await writeFile(join(configRoot, "settings.json"), "sentinel");
    const originalCache = await lstat(cacheRoot, { bigint: true });

    await expect(service.clear()).resolves.toEqual({
      cleared: true,
      removed: { bytes: 4, entries: 2 },
    });
    expect(await readdir(cacheRoot)).toEqual([]);
    const replacementCache = await lstat(cacheRoot, { bigint: true });
    expect({ dev: replacementCache.dev, ino: replacementCache.ino }).not.toEqual({
      dev: originalCache.dev,
      ino: originalCache.ino,
    });
    expect(await readdir(configRoot)).toEqual(["settings.json"]);
    expect((await readdir(join(cacheRoot, ".."))).sort()).toEqual([
      "cache",
      "config",
    ]);
  });

  it("fails closed for linked cache entries", async () => {
    const { cacheRoot, configRoot, service } = await fixture(true);
    const outside = join(configRoot, "settings.json");
    await writeFile(outside, "sentinel");
    await link(outside, join(cacheRoot, "hard-link.bin"));
    await expect(service.clear()).rejects.toThrow("Cache operation failed");

    if (process.platform !== "win32") {
      await rm(join(cacheRoot, "hard-link.bin"));
      await symlink(outside, join(cacheRoot, "symbolic-link.bin"));
      await expect(service.clear()).rejects.toThrow("Cache operation failed");
    }
    expect(await readdir(configRoot)).toEqual(["settings.json"]);
  });
});

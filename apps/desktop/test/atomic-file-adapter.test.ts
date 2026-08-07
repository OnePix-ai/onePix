import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createAtomicFileAdapter } from "../src/main/atomic-file-adapter.js";

describe("createAtomicFileAdapter", () => {
  let root = "";

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "onepix-atomic-file-"));
  });

  afterEach(async () => {
    await chmod(root, 0o700).catch(() => undefined);
    await rm(root, { force: true, recursive: true });
  });

  it("atomically replaces an app-owned file with restrictive permissions", async () => {
    const file = createAtomicFileAdapter(root, "settings.json");

    await file.writeAtomic(new TextEncoder().encode('{"theme":"dark"}'));
    await file.writeAtomic(new TextEncoder().encode('{"theme":"light"}'));

    expect(new TextDecoder().decode(await file.readAtomic())).toBe('{"theme":"light"}');
    expect(new TextDecoder().decode(await readFile(join(root, "settings.json")))).toBe(
      '{"theme":"light"}',
    );
    if (process.platform !== "win32") {
      expect((await stat(join(root, "settings.json"))).mode & 0o077).toBe(0);
    }
    expect((await readdir(root)).sort()).toEqual(["settings.json"]);
  });

  it("returns absent for a missing file and rejects traversal names", async () => {
    await expect(
      createAtomicFileAdapter(root, "credentials.bin").readAtomic(),
    ).resolves.toBeUndefined();
    expect(() => createAtomicFileAdapter(root, "../credentials.bin")).toThrow(
      "Invalid atomic file",
    );
  });

  it("bounds reads and sanitizes filesystem failures", async () => {
    const path = join(root, "settings.json");
    await writeFile(path, new Uint8Array(1_048_577));
    const file = createAtomicFileAdapter(root, "settings.json");

    await expect(file.readAtomic()).rejects.toThrow("Atomic persistence failed");
    await expect(file.readAtomic()).rejects.not.toThrow(root);

    await mkdir(join(root, "credentials.bin"));
    const directory = createAtomicFileAdapter(root, "credentials.bin");
    await expect(directory.writeAtomic(new TextEncoder().encode("provider-secret")))
      .rejects.toThrow("Atomic persistence failed");
    await expect(directory.writeAtomic(new TextEncoder().encode("provider-secret")))
      .rejects.not.toThrow(/provider-secret|onepix-atomic-file/);
  });
});

import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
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

  it("does not overwrite a credential changed while an OS decrypt was pending", async () => {
    const store = createAtomicFileAdapter(root, "credentials.bin");
    await store.writeAtomic(Uint8Array.of(1));
    const original = await store.readAtomic();
    await store.writeAtomic(Uint8Array.of(2));
    await expect(store.writeAtomic(Uint8Array.of(3), original)).rejects.toThrow("Atomic persistence failed");
    expect(await store.readAtomic()).toEqual(Uint8Array.of(2));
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

  it("creates an absent file exclusively and never overwrites the winner", async () => {
    const file = createAtomicFileAdapter(root, "settings.json");

    await expect(file.writeNewAtomic(new TextEncoder().encode("first"))).resolves.toBe(true);
    await expect(file.writeNewAtomic(new TextEncoder().encode("second"))).resolves.toBe(false);

    expect(new TextDecoder().decode(await file.readAtomic())).toBe("first");
    expect((await readdir(root)).sort()).toEqual(["settings.json"]);
  });

  it("backs up the previous valid JSON before replacement", async () => {
    const backups = join(root, "backups");
    await mkdir(backups, { mode: 0o700 });
    const file = createAtomicFileAdapter(root, "settings.json", {
      previous: { fileName: "settings.json.previous", root: backups },
    });

    await file.writeAtomic(new TextEncoder().encode("first"));
    await file.writeAtomic(new TextEncoder().encode("second"));

    expect(await readFile(join(root, "settings.json"), "utf8")).toBe("second");
    expect(await readFile(join(backups, "settings.json.previous"), "utf8")).toBe("first");
  });

  it("does not create a previous-secret file when no backup target is configured", async () => {
    const file = createAtomicFileAdapter(root, "credentials.bin");
    await file.writeAtomic(new TextEncoder().encode("ciphertext-a"));
    await file.writeAtomic(new TextEncoder().encode("ciphertext-b"));

    expect((await readdir(root)).sort()).toEqual(["credentials.bin"]);
  });

  it("rejects linked targets without replacing either linked inode", async () => {
    const outside = join(root, "outside.json");
    const target = join(root, "settings.json");
    await writeFile(outside, "sentinel", { mode: 0o600 });
    await link(outside, target);
    const hardLinked = createAtomicFileAdapter(root, "settings.json");
    await expect(hardLinked.writeAtomic(new TextEncoder().encode("replacement")))
      .rejects.toThrow("Atomic persistence failed");
    expect(await readFile(outside, "utf8")).toBe("sentinel");

    if (process.platform !== "win32") {
      await rm(target);
      await symlink(outside, target);
      const symbolic = createAtomicFileAdapter(root, "settings.json");
      await expect(symbolic.writeAtomic(new TextEncoder().encode("replacement")))
        .rejects.toThrow("Atomic persistence failed");
      expect(await readFile(outside, "utf8")).toBe("sentinel");
    }
  });

  it("leaves original bytes untouched when the backup destination is invalid", async () => {
    const backups = join(root, "backups");
    await mkdir(backups, { mode: 0o700 });
    const file = createAtomicFileAdapter(root, "settings.json", {
      previous: { fileName: "settings.json.previous", root: backups },
    });
    await file.writeAtomic(new TextEncoder().encode("original"));
    await mkdir(join(backups, "settings.json.previous"));

    await expect(file.writeAtomic(new TextEncoder().encode("replacement")))
      .rejects.toThrow("Atomic persistence failed");
    expect(await readFile(join(root, "settings.json"), "utf8")).toBe("original");
  });
});

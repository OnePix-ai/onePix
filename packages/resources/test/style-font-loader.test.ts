import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { FileResourceAttachmentStore } from "../../persistence/src/resource-attachment-store.js";
import { getPackagedStyleFont, StyleFontLoader } from "../src/node/style-font-loader.js";
import * as pinnedFiles from "../src/node/blob-store.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const scope = { kind: "global" } as const;
const identity = { id: "style.editorial", kind: "style", scope } as const;
const context = { actor: "agent", task_scope: scope, allow_global: true } as const;
const scDigest = "a5822f9d6ef83d113dd94741221c16ba7a321f63033a02bd164968188995d547";
async function setup() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-style-font-"))); roots.push(root);
  const files = new FileResourceAttachmentStore({ root, isSystemId: () => false });
  return { files, loader: new StyleFontLoader({ packagedRoot: resolve("resources"), files }) };
}

it("loads the actual pinned packaged Chinese font and rejects a substituted digest", async () => {
  const { loader } = await setup();
  const loaded = await loader.load(context, identity, { kind: "packaged", id: "noto-sans-sc", digest: scDigest });
  expect(createHash("sha256").update(loaded.bytes).digest("hex")).toBe(scDigest);
  expect(loaded).toMatchObject({ family: "onePix Sans SC", digest: scDigest, media_type: "font/woff2", license: "OFL-1.1" });
  expect(new TextDecoder().decode(loaded.bytes.subarray(0, 4))).toBe("wOF2");
  await expect(loader.load(context, identity, { kind: "packaged", id: "noto-sans-sc", digest: "a".repeat(64) })).rejects.toThrow("Packaged font digest");
});

it.each([
  ["smiley-sans", "Smiley Sans", "smiley-sans.woff2"],
  ["zcool-kuaile", "ZCOOL KuaiLe", "zcool-kuaile.woff2"],
  ["lxgw-marker-gothic", "LXGW Marker Gothic", "lxgw-marker-gothic.woff2"],
  ["zhuque-fangsong", "Zhuque Fangsong", "zhuque-fangsong.woff2"],
  ["ma-shan-zheng", "Ma Shan Zheng", "ma-shan-zheng.woff2"],
] as const)("loads the exact approved title font %s", async (id, family, file) => {
  const { loader } = await setup();
  const source = await readFile(resolve("resources/fonts", file));
  const font = getPackagedStyleFont(id);
  expect(font).toEqual({ kind: "packaged", id, digest: createHash("sha256").update(source).digest("hex") });
  const loaded = await loader.load(context, identity, font);
  expect(loaded).toMatchObject({ family, digest: font.digest, license: "OFL-1.1", media_type: "font/woff2" });
  expect(source.equals(loaded.bytes)).toBe(true);
  await expect(loader.load(context, identity, { ...font, digest: "a".repeat(64) })).rejects.toThrow("Packaged font digest");
});

it("reads all owned custom font bytes while refusing another style's attachment", async () => {
  const { loader, files } = await setup();
  const packaged = await loader.load(context, identity, { kind: "packaged", id: "noto-sans-sc", digest: scDigest });
  const saved = await files.put({ ...context, allow_global_write: true }, identity, { bytes: packaged.bytes, media_type: "font/woff2" });
  if (saved.status !== "ok") throw new Error(saved.error.message);
  const font = { kind: "attachment", family: "My Chinese Font", file: saved.value } as const;
  const loaded = await loader.load(context, identity, font);
  expect(loaded.bytes.byteLength).toBe(packaged.bytes.byteLength);
  expect(createHash("sha256").update(loaded.bytes).digest("hex")).toBe(scDigest);
  expect(loaded.license).toBe("unspecified");
  await expect(loader.load(context, { ...identity, id: "style.other" }, font)).rejects.toThrow("this style");
}, 90_000);

it("honors scope and cancellation before reading packaged or custom sources", async () => {
  const { loader } = await setup();
  const reference = { kind: "packaged", id: "noto-sans-sc", digest: scDigest } as const;
  const project = { kind: "project", project_id: `project_${"a".repeat(26)}` } as const;
  await expect(loader.load(context, { ...identity, scope: project }, reference)).rejects.toThrow();
  await expect(loader.load(context, identity, reference, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
});

it("shares exact packaged bytes only inside one snapshot while checking every caller", async () => {
  const { loader } = await setup();
  const opened = vi.spyOn(pinnedFiles, "openPinnedFile");
  const reference = { kind: "packaged", id: "noto-sans-sc", digest: scDigest } as const;
  let escaped: Pick<StyleFontLoader, "load"> | undefined;
  try {
    await loader.withPackagedSnapshot(async snapshot => {
      escaped = snapshot;
      const first = await snapshot.load(context, identity, reference);
      first.bytes.fill(0);
      const second = await snapshot.load(context, identity, reference);
      expect(createHash("sha256").update(second.bytes).digest("hex")).toBe(scDigest);
      const latin = await snapshot.load(context, identity, { kind: "packaged", id: "noto-sans", digest: "086bfcad0e112af1c9ac0cdea1744dfb11dfdda61906ceee1b32439437096add" });
      expect(latin.digest).not.toBe(second.digest);
      await expect(snapshot.load(context, identity, { ...reference, digest: "f".repeat(64) })).rejects.toThrow("Packaged font digest");
      const project = { kind: "project", project_id: `project_${"a".repeat(26)}` } as const;
      await expect(snapshot.load(context, { ...identity, scope: project }, reference)).rejects.toThrow();
      await expect(snapshot.load(context, identity, reference, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
      expect(opened.mock.calls.map(call => call[1])).toEqual([["fonts", "noto-sans-sc-variable.woff2"], ["fonts", "noto-sans-variable.woff2"]]);
    });
    await expect(escaped!.load(context, identity, reference)).rejects.toThrow(/snapshot.*closed/iu);
    await loader.load(context, identity, reference);
    expect(opened).toHaveBeenCalledTimes(3);
  } finally { opened.mockRestore(); }
});

it("does not cache a failed font read and discards a completed snapshot before the next initialization", async () => {
  const { files } = await setup();
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-style-font-snapshot-"))); roots.push(root);
  await mkdir(join(root, "fonts"));
  const path = join(root, "fonts", "noto-sans-sc-variable.woff2");
  const loader = new StyleFontLoader({ packagedRoot: root, files });
  const reference = { kind: "packaged", id: "noto-sans-sc", digest: scDigest } as const;
  const originalOpen = pinnedFiles.openPinnedFile;
  const opened = vi.spyOn(pinnedFiles, "openPinnedFile");
  try {
    await loader.withPackagedSnapshot(async snapshot => {
      await expect(snapshot.load(context, identity, reference)).rejects.toThrow();
      await expect(snapshot.load(context, identity, reference)).rejects.toThrow();
      expect(opened).toHaveBeenCalledTimes(2);
      await copyFile(resolve("resources/fonts/noto-sans-sc-variable.woff2"), path);
      opened.mockImplementationOnce(async (...args) => {
        const file = await originalOpen(...args);
        return { ...file, close: async () => { await file.close(); throw Error("font close failed"); } };
      });
      await expect(snapshot.load(context, identity, reference)).rejects.toThrow("font close failed");
      expect((await snapshot.load(context, identity, reference)).digest).toBe(scDigest);
      expect(opened).toHaveBeenCalledTimes(4);
    });
    const changed = await readFile(path); changed[changed.length - 1]! ^= 1; await writeFile(path, changed);
    await loader.withPackagedSnapshot(async snapshot => {
      await expect(snapshot.load(context, identity, reference)).rejects.toThrow("pinned source");
      await expect(snapshot.load(context, identity, reference)).rejects.toThrow("pinned source");
    });
    await expect(loader.load(context, identity, reference)).rejects.toThrow("pinned source");
    expect(opened).toHaveBeenCalledTimes(7);
  } finally { opened.mockRestore(); }
});

it("keeps custom attachments live and isolated from packaged snapshots", async () => {
  const { loader, files } = await setup();
  const source = new Uint8Array([119, 79, 70, 50, 1, 2, 3, 4]);
  const saved = await files.put({ ...context, allow_global_write: true }, identity, { bytes: source, media_type: "font/woff2" });
  if (saved.status !== "ok") throw Error(saved.error.message);
  const font = { kind: "attachment", family: "Owned", file: saved.value } as const;
  const reads = vi.spyOn(files, "readRange");
  try {
    await loader.withPackagedSnapshot(async snapshot => {
      (await snapshot.load(context, identity, font)).bytes.fill(0);
      expect((await snapshot.load(context, identity, font)).bytes).toEqual(source);
      await expect(snapshot.load(context, { ...identity, id: "style.other" }, font)).rejects.toThrow("this style");
      expect(reads).toHaveBeenCalledTimes(2);
    });
  } finally { reads.mockRestore(); }
});

it("refuses a custom read that completes after its initialization snapshot has closed", async () => {
  const { loader, files } = await setup();
  const saved = await files.put({ ...context, allow_global_write: true }, identity, { bytes: new Uint8Array([119, 79, 70, 50]), media_type: "font/woff2" });
  if (saved.status !== "ok") throw Error(saved.error.message);
  let release!: () => void, entered!: () => void;
  const completed = new Promise<void>(resolve => { release = resolve; });
  const reading = new Promise<void>(resolve => { entered = resolve; });
  const original = files.readRange.bind(files);
  const reads = vi.spyOn(files, "readRange").mockImplementationOnce(async (...args) => {
    const result = await original(...args); entered(); await completed; return result;
  });
  let outcome: Promise<unknown> | undefined;
  try {
    await loader.withPackagedSnapshot(async snapshot => {
      outcome = snapshot.load(context, identity, { kind: "attachment", family: "Owned", file: saved.value }).then(value => ({ value }), error => ({ error }));
      await reading;
    });
    release();
    expect(await outcome).toMatchObject({ error: { message: "Packaged font snapshot is closed" } });
  } finally { release(); await outcome; reads.mockRestore(); }
});

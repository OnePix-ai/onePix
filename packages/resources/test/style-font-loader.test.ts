import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { FileResourceAttachmentStore } from "../../persistence/src/resource-attachment-store.js";
import { StyleFontLoader } from "../src/node/style-font-loader.js";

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

it("reads all owned custom font bytes while refusing another style's attachment", async () => {
  const { loader, files } = await setup();
  const packaged = await loader.load(context, identity, { kind: "packaged", id: "noto-sans-sc", digest: scDigest });
  const saved = await files.put(context, identity, { bytes: packaged.bytes, media_type: "font/woff2" });
  if (saved.status !== "ok") throw new Error(saved.error.message);
  const font = { kind: "attachment", family: "My Chinese Font", file: saved.value } as const;
  const loaded = await loader.load(context, identity, font);
  expect(loaded.bytes.byteLength).toBe(packaged.bytes.byteLength);
  expect(createHash("sha256").update(loaded.bytes).digest("hex")).toBe(scDigest);
  expect(loaded.license).toBe("unspecified");
  await expect(loader.load(context, { ...identity, id: "style.other" }, font)).rejects.toThrow("this style");
});

it("honors scope and cancellation before reading packaged or custom sources", async () => {
  const { loader } = await setup();
  const reference = { kind: "packaged", id: "noto-sans-sc", digest: scDigest } as const;
  const project = { kind: "project", project_id: `project_${"a".repeat(26)}` } as const;
  await expect(loader.load(context, { ...identity, scope: project }, reference)).rejects.toThrow();
  await expect(loader.load(context, identity, reference, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
});

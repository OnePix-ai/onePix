import { mkdtemp, readdir, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { FileResourceAttachmentStore } from "../../persistence/src/resource-attachment-store.js";
import { StyleFontLoader } from "../src/node/style-font-loader.js";
import { prepareStyleScene } from "../src/node/style-profile-compiler.js";
import { CompositeTemplateBundleLoader } from "../src/node/managed-render-style.js";
import { StylePlanePublisher } from "../src/node/style-plane-publisher.js";
import { context, source, scene, scDigest } from "./style-profile-fixture.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function directory() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-style-publish-"))); roots.push(root); return root;
}
async function fixture() {
  const root = await directory();
  const files = new FileResourceAttachmentStore({ root, isSystemId: () => false });
  const fonts = new StyleFontLoader({ packagedRoot: resolve("resources"), files });
  const prepared = await prepareStyleScene(context, source(), { ...scene(), caption: null }, fonts);
  return { root, fonts, files, plane: prepared.text_planes[0]! };
}

it("publishes an immutable controlled plane readable through the actual composite bundle validator after restart", async () => {
  const { root, plane } = await fixture();
  const ref = await new StylePlanePublisher(root).publish(plane);
  const loaded = await new CompositeTemplateBundleLoader(resolve("resources"), root).load(ref.id, ref.version, ref.digest);
  expect(loaded.manifest.canvas).toEqual({ dpr: 1, width: 640, height: 360 });
  expect(loaded.manifest.parameters.title?.enum).toEqual(["山河 · 一素"]);
  expect(loaded.files.find(file => file.mediaType === "font/woff2")?.sha256).toBe(scDigest);
  expect(await new StylePlanePublisher(root).publish(plane)).toEqual(ref);
  const changed = { ...plane, files: plane.files.map((file, index) => ({ ...file, bytes: index === 0 ? new Uint8Array([1, 2, 3]) : file.bytes })) };
  await expect(new StylePlanePublisher(root).publish(changed)).rejects.toThrow();
  const stillOriginal = await new CompositeTemplateBundleLoader(resolve("resources"), root).load(ref.id, ref.version, ref.digest);
  expect(stillOriginal.manifest.digest).toBe(ref.digest);
});

it("rejects symbolic-link publication paths without touching their destination and honors cancellation", async () => {
  const { root, plane } = await fixture();
  const outside = await directory();
  await symlink(outside, join(root, "templates"), process.platform === "win32" ? "junction" : "dir");
  await expect(new StylePlanePublisher(root).publish(plane)).rejects.toThrow();
  expect(await readdir(outside)).toEqual([]);
  const clean = await directory();
  await expect(new StylePlanePublisher(clean).publish(plane, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  expect(await readdir(clean)).toEqual([]);
});

it("validates actual font structure before returning a ready bundle reference", async () => {
  const { root, fonts, files } = await fixture();
  const profile = source();
  const ref = profile.metadata.ref;
  const attachment = await files.put(context, { id: ref.id, kind: ref.kind, scope: ref.scope }, { bytes: new Uint8Array([119, 79, 70, 50]), media_type: "font/woff2" });
  if (attachment.status !== "ok") throw Error(attachment.error.message);
  profile.body.rules.fonts = [{ kind: "attachment", family: "Broken Font", file: attachment.value }];
  const { resourceContentDigest } = await import("../../persistence/src/resource-owner-store.js");
  profile.metadata.ref.digest = resourceContentDigest(profile);
  const prepared = await prepareStyleScene(context, profile, { ...scene(), caption: null }, fonts);
  await expect(new StylePlanePublisher(root).publish(prepared.text_planes[0]!)).rejects.toThrow(/font|WOFF|media/iu);
});

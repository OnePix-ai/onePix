import {freshOutputRoot} from "../../../tests/support/invocation-output.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { computeTemplateBundleDigest } from "../src/template-bundle/digest.js";
import { CompositeTemplateBundleLoader, ImmutableTemplateCatalog } from "../src/node/index.js";

const packagedRoot = resolve("resources");
const evidenceBase = freshOutputRoot("managed-render-style");

async function retainedFixture() {
  const root = join(evidenceBase, `immutable-style-history-${randomUUID()}`);
  await mkdir(root, { recursive: true });
  return root;
}

// Full catalog scans and historical blob verification perform real filesystem I/O.
it("reads exact historical managed revisions without adding them to the active packaged catalog", async () => {
  const root = await retainedFixture();
  const packaged = await new ImmutableTemplateCatalog(packagedRoot).list();
  const first = packaged.find(item => !item.hidden)!;
  const original = await new CompositeTemplateBundleLoader(packagedRoot, root).load(first.id, first.version, first.digest);
  const id = `onepix.${first.canvas.width}x${first.canvas.height}.user-${"b".repeat(26)}`;
  const snapshots: Array<{ path: string; bytes: Buffer }> = [];
  for (const file of original.files) {
    const bytes = Buffer.from(file.readBytes());
    const path = join(root, "templates", "blobs", "sha256", file.sha256.slice(0, 2), file.sha256);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, bytes);
    snapshots.push({ path, bytes });
  }
  const references = [];
  for (const revision of [0, 1]) {
    const candidate = { ...original.manifest, id, version: `1.0.${revision}`, displayName: `Preserved revision ${revision}` };
    const digest = await computeTemplateBundleDigest(candidate);
    const manifest = { ...candidate, digest };
    const path = join(root, "templates", "builtin", id, manifest.version, digest, "manifest.json");
    await mkdir(join(path, ".."), { recursive: true });
    const bytes = Buffer.from(JSON.stringify(manifest) + "\n");
    await writeFile(path, bytes);
    snapshots.push({ path, bytes });
    references.push({ id, version: manifest.version, digest });
  }
  for (const ref of references) {
    const loaded = await new CompositeTemplateBundleLoader(packagedRoot, root).load(ref.id, ref.version, ref.digest);
    expect(loaded.manifest).toMatchObject(ref);
    expect(loaded.files.map(file => createHash("sha256").update(file.readBytes()).digest("hex"))).toEqual(original.files.map(file => file.sha256));
  }
  expect((await new ImmutableTemplateCatalog(packagedRoot).list()).map(item => item.id)).not.toContain(id);
  await expect(new CompositeTemplateBundleLoader(packagedRoot, root).load(id, "1.0.0", "0".repeat(64))).rejects.toThrow();
  for (const snapshot of snapshots) expect(await readFile(snapshot.path)).toEqual(snapshot.bytes);
}, 60_000);

it("refuses an absent managed root without creating it", async () => {
  const root = await retainedFixture();
  const absent = join(root, "absent-managed");
  expect(() => new CompositeTemplateBundleLoader(packagedRoot, absent)).toThrow();
  const { lstat } = await import("node:fs/promises");
  expect(await lstat(absent).catch(() => null)).toBeNull();
});

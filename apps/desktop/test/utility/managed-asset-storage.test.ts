import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { FileAssetCatalogStore } from "@onepix/persistence";
import { createManagedAssetDirectory } from "../../../../packages/node-engine/src/internal/utility/resources/managed-asset-directory.js";
import { publishedAssetFixture } from "../../../../packages/persistence/test/asset-publication-fixture.js";

async function retainedPublication(migrated = true) {
  const value = await publishedAssetFixture(undefined, { migrated });
  const { root, tasksRoot, publication, scopeRoot, native } = value;
  const signal = new AbortController().signal;
  const entry = value.fixture.manifest.entries.find(row => row.id === "front")!;
  const staged = join(tasksRoot, publication.publication_task_id, entry.path);
  const exported = join(scopeRoot, "onepix-output", publication.publication_task_id, "media", publication.publication_task_id, entry.path);
  const dispose = async () => {
    await native.nativeSource.dispose();
    await rm(root, { recursive: true, force: true });
  };
  return { ...value, signal, entry, staged, exported, dispose };
}

it("leaves an unmigrated publication and its workspace bytes untouched", async () => {
  const f = await retainedPublication(false);
  try {
    await expect(f.reader.open(f.publication, f.signal)).rejects.toThrow("asset_root_unbound");
    expect(await f.publications.loadLocation(f.publication.version)).toMatchObject({
      revision: 0, binding: f.publication.root_binding,
    });
    expect(await readFile(f.exported)).toEqual(Buffer.from(f.fixture.bytes.front));
  } finally {
    await f.dispose();
  }
});

it("opens a migrated version after the workspace is moved without changing its receipt", async () => {
  const f = await retainedPublication();
  try {
    const moved = join(f.root, "previous-workspace");
    await rename(f.scopeRoot, moved);
    await expect(f.reader.readEntry(f.publication, f.entry, f.signal)).resolves.toEqual(f.fixture.bytes.front);
    expect(await f.publications.findPublication(f.publication.version)).toEqual(f.publication);
    expect(await f.publications.loadLocation(f.publication.version)).toMatchObject({
      revision: 1, binding: await f.managedStorage.binding(f.publication.version.scope),
    });
    expect(await readFile(f.exported.replace(f.scopeRoot, moved))).toEqual(Buffer.from(f.fixture.bytes.front));
  } finally {
    await f.dispose();
  }
});

it("shows a migrated package as available on its first directory query", async () => {
  const f = await retainedPublication();
  try {
    await rename(f.scopeRoot, join(f.root, "previous-workspace"));
    await new FileAssetCatalogStore(f.root).select(f.publication, f.fixture.manifest, 0, f.signal);
    const sourceRoot = await f.managedStorage.binding(f.publication.version.scope);
    const directory = createManagedAssetDirectory({
      root: f.root,
      packages: f.reader,
      admit: async ({ session_id, read_version }) => ({
        task_session_id: session_id,
        source_scopes: [f.publication.version.scope],
        authority_digest: "a".repeat(64),
        ...(read_version ? { source_root: sourceRoot } : {}),
      }),
    });
    const page = await directory.query(`task_session_${"d".repeat(26)}`, { schema_version: 1, limit: 4, cursor: null, required_views: [] }, f.signal);
    expect(page.items).toMatchObject([{ version: f.publication.version, availability: "available", adoptable: true }]);
  } finally {
    await f.dispose();
  }
});

it("checks the current managed binding and the original publication identity", async () => {
  const f = await retainedPublication();
  try {
    await expect(f.reader.verifyPublication(f.publication, f.signal, f.publication.root_binding)).rejects.toThrow("asset_root_unbound");
    const forged = { ...f.publication, source_work: { ...f.publication.source_work, digest: "f".repeat(64) } };
    await expect(f.reader.open(forged, f.signal)).rejects.toThrow("asset_publication_identity_conflict");
    const central = await f.managedStorage.binding(f.publication.version.scope, f.signal);
    await expect(f.reader.verifyPublication(f.publication, f.signal, central)).resolves.toBeUndefined();
  } finally {
    await f.dispose();
  }
});

it("reports missing managed bytes without repairing from the workspace", async () => {
  const f = await retainedPublication();
  try {
    await rm(f.staged);
    await expect(f.reader.readEntry(f.publication, f.entry, f.signal)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(f.staged)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(f.exported)).toEqual(Buffer.from(f.fixture.bytes.front));
    await f.references.beginDeletion(f.publication.version, "test_delete_asset", async () => undefined);
    await expect(f.reader.open(f.publication, f.signal)).rejects.toThrow("asset_deleted");
  } finally {
    await f.dispose();
  }
});

it("reports corrupted managed bytes without replacing them from the workspace", async () => {
  const f = await retainedPublication();
  try {
    const corrupt = Buffer.from(f.fixture.bytes.front);
    corrupt[0] = corrupt[0]! ^ 0xff;
    await writeFile(f.staged, corrupt);
    await expect(f.reader.verifyPublication(f.publication, f.signal)).rejects.toThrow("asset_package_changed");
    expect(await readFile(f.staged)).toEqual(corrupt);
    expect(await readFile(f.exported)).toEqual(Buffer.from(f.fixture.bytes.front));
  } finally {
    await f.dispose();
  }
});

it("classifies an unavailable managed data directory without accessing an export", async () => {
  const f = await retainedPublication();
  try {
    await rename(f.tasksRoot, join(f.root, "moved-tasks"));
    await expect(f.managedStorage.binding(f.publication.version.scope, f.signal)).rejects.toThrow("asset_root_unbound");
    await expect(f.reader.open(f.publication, f.signal)).rejects.toThrow("asset_root_unbound");
    expect(await readFile(f.exported)).toEqual(Buffer.from(f.fixture.bytes.front));
  } finally {
    await f.dispose();
  }
});

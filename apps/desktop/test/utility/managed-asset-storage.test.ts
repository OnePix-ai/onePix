import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AssetLocationService } from "@onepix/application";
import { FileAssetCatalogStore } from "@onepix/persistence";
import { AssetLocationOwner } from "../../../../packages/node-engine/src/internal/utility/assets/location-owner.js";
import { createManagedAssetDirectory } from "../../../../packages/node-engine/src/internal/utility/resources/managed-asset-directory.js";
import { ManagedAssetStorage } from "../../../../packages/node-engine/src/internal/shared/managed-asset-storage.js";
import { heldRecordLease } from "../../../../packages/persistence/src/agent-record-lease.js";
import { publishedAssetFixture } from "../../../../packages/persistence/test/asset-publication-fixture.js";

async function legacyPublication(options: { revisedLegacyRoot?: boolean; checkRestoreLease?: boolean } = {}) {
  const value = await publishedAssetFixture();
  const { root, tasksRoot, artifacts, publication, scopeRoot, native } = value;
  const signal = new AbortController().signal;
  const storage = new ManagedAssetStorage({
    root,
    tasksRoot,
    artifacts: options.checkRestoreLease ? {
      restoreMissingStream: async request => {
        heldRecordLease(root, "asset-publications-v1");
        return artifacts.restoreMissingStream(request);
      },
    } : artifacts,
    source: native.nativeSource,
    locateLegacy: async (_publication, _signal, binding) => {
      const revision = options.revisedLegacyRoot ? binding.revision + 1 : binding.revision;
      return { path: scopeRoot, identity: native.globalRootIdentity, revision, binding: { ...binding, revision } };
    },
  });
  const entry = value.fixture.manifest.entries.find(row => row.id === "front")!;
  const staged = join(tasksRoot, publication.publication_task_id, entry.path);
  const exported = join(scopeRoot, "onepix-output", publication.publication_task_id, "media", publication.publication_task_id, entry.path);
  const dispose = async () => {
    await native.nativeSource.dispose();
    await rm(root, { recursive: true, force: true });
  };
  return { ...value, signal, storage, entry, staged, exported, dispose };
}

it("migrates the verified staging closure after the workspace is moved", async () => {
  const f = await legacyPublication();
  try {
    const moved = join(f.root, "previous-workspace");
    await rename(f.scopeRoot, moved);
    await expect(f.storage.packages.readEntry(f.publication, f.entry, f.signal)).resolves.toEqual(f.fixture.bytes.front);
    expect(await f.publications.findPublication(f.publication.version)).toEqual(f.publication);
    const location = await f.publications.loadLocation(f.publication.version);
    expect(location.revision).toBe(1);
    expect(location.binding).toEqual(await f.storage.binding(f.publication.version.scope));
    expect(await readFile(f.exported.replace(f.scopeRoot, moved))).toEqual(Buffer.from(f.fixture.bytes.front));
  } finally {
    await f.dispose();
  }
});

it("shows the migrated package as available on its first directory query", async () => {
  const f = await legacyPublication();
  try {
    await rename(f.scopeRoot, join(f.root, "previous-workspace"));
    await new FileAssetCatalogStore(f.root).select(f.publication, f.fixture.manifest, 0, f.signal);
    const sourceRoot = await f.storage.binding(f.publication.version.scope);
    const directory = createManagedAssetDirectory({
      root: f.root,
      packages: f.storage.packages,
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

it("rebind verifies the approved central location and increments the revision only for the migration", async () => {
  const f = await legacyPublication();
  try {
    const version = f.publication.version;
    const central = await f.storage.binding(version.scope);
    const service = new AssetLocationService(new AssetLocationOwner({
      publications: f.publications,
      reader: f.storage.packages,
      authorize: async () => central,
    }));
    await service.rebind({ version, expected_revision: 0 }, f.signal);
    await service.rebind({ version, expected_revision: 1 }, f.signal);
    expect(await f.publications.loadLocation(version)).toMatchObject({ binding: central, revision: 1 });
  } finally {
    await f.dispose();
  }
});

it("does not migrate during a rebind admitted for a different central root identity", async () => {
  const f = await legacyPublication();
  try {
    const version = f.publication.version;
    const central = await f.storage.binding(version.scope);
    const service = new AssetLocationService(new AssetLocationOwner({
      publications: f.publications,
      reader: f.storage.packages,
      authorize: async () => ({ ...central, identity: f.native.globalRootIdentity }),
    }));
    await expect(service.rebind({ version, expected_revision: 0 }, f.signal)).rejects.toThrow("asset_root_unbound");
    expect(await f.publications.loadLocation(version)).toMatchObject({ binding: f.publication.root_binding, revision: 0 });
  } finally {
    await f.dispose();
  }
});

it("restores absent staging bytes only from the authenticated legacy closure", async () => {
  const f = await legacyPublication({ revisedLegacyRoot: true, checkRestoreLease: true });
  try {
    await rm(f.staged);
    const forged = { ...f.publication, source_work: { ...f.publication.source_work, digest: "f".repeat(64) } };
    await expect(f.storage.packages.open(forged, f.signal)).rejects.toThrow();
    await expect(readFile(f.staged)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(f.storage.packages.readEntry(f.publication, f.entry, f.signal)).resolves.toEqual(f.fixture.bytes.front);
    expect(await readFile(f.staged)).toEqual(Buffer.from(f.fixture.bytes.front));
    await rm(f.staged);
    await expect(f.storage.packages.readEntry(f.publication, f.entry, f.signal)).rejects.toMatchObject({ code: "ENOENT" });
    await f.references.beginDeletion(f.publication.version, "test_delete_asset", async () => undefined);
    await expect(f.storage.migrateRetained(f.signal)).resolves.toBe(0);
    await expect(readFile(f.staged)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(f.exported)).toEqual(Buffer.from(f.fixture.bytes.front));
  } finally {
    await f.dispose();
  }
});

it("migrates a retained asset with no catalog selection or staging before the workspace is removed", async () => {
  const f = await legacyPublication();
  try {
    await rm(join(f.tasksRoot, f.publication.publication_task_id), { recursive: true });
    await expect(f.storage.migrateRetained(f.signal)).resolves.toBe(0);
    expect((await f.publications.loadLocation(f.publication.version)).binding)
      .toEqual(await f.storage.binding(f.publication.version.scope));
    expect(await readFile(f.exported)).toEqual(Buffer.from(f.fixture.bytes.front));
    await rename(f.scopeRoot, join(f.root, "previous-workspace"));
    await expect(f.storage.packages.readEntry(f.publication, f.entry, f.signal)).resolves.toEqual(f.fixture.bytes.front);
  } finally {
    await f.dispose();
  }
});

it("keeps the original location when another entry in the legacy closure is damaged", async () => {
  const f = await legacyPublication();
  try {
    await rm(join(f.tasksRoot, f.publication.publication_task_id), { recursive: true });
    const corrupt = Buffer.from(f.fixture.bytes.front);
    corrupt[0] = corrupt[0]! ^ 0xff;
    await writeFile(f.exported, corrupt);
    await expect(f.storage.migrateRetained(f.signal)).resolves.toBe(1);
    await expect(f.storage.packages.open(f.publication, f.signal)).rejects.toThrow("asset_package_changed");
    await expect(readFile(f.staged)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await f.publications.loadLocation(f.publication.version)).binding).toEqual(f.publication.root_binding);
    expect(await readFile(f.exported)).toEqual(corrupt);
  } finally {
    await f.dispose();
  }
});

it("does not replace a conflicting staging entry with the legacy export", async () => {
  const f = await legacyPublication();
  try {
    const corrupt = Buffer.from(f.fixture.bytes.front);
    corrupt[0] = corrupt[0]! ^ 0xff;
    await writeFile(f.staged, corrupt);
    await expect(f.storage.packages.open(f.publication, f.signal)).rejects.toThrow("asset_package_changed");
    expect((await f.publications.loadLocation(f.publication.version)).binding).toEqual(f.publication.root_binding);
    expect(await readFile(f.staged)).toEqual(corrupt);
    expect(await readFile(f.exported)).toEqual(Buffer.from(f.fixture.bytes.front));
  } finally {
    await f.dispose();
  }
});

it("classifies an unavailable managed data directory without accessing an export", async () => {
  const f = await legacyPublication();
  try {
    await f.storage.locate(f.publication, f.signal);
    await rename(f.tasksRoot, join(f.root, "moved-tasks"));
    await expect(f.storage.binding(f.publication.version.scope, f.signal)).rejects.toThrow("asset_root_unbound");
    await expect(f.storage.packages.open(f.publication, f.signal)).rejects.toThrow("asset_root_unbound");
    expect(await readFile(f.exported)).toEqual(Buffer.from(f.fixture.bytes.front));
  } finally {
    await f.dispose();
  }
});

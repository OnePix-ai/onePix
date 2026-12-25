import { expect, it } from "vitest";
import { rm } from "node:fs/promises";
import { assetFixtureHash } from "../../../../packages/application/test/asset-adoption-fixture.js";
import { FileAssetCatalogStore } from "@onepix/persistence";
import { publishedAssetFixture } from "../../../../packages/persistence/test/asset-publication-fixture.js";
import * as directory from "../../../../packages/node-engine/src/internal/utility/resources/managed-asset-directory.js";

it("queries verified current media through fresh native scope admissions and rejects revoked access", async () => {
  expect(directory.createManagedAssetDirectory).toBeDefined();
  const fixture = await publishedAssetFixture(asset => {
    asset.manifest.metadata = { description: "海滩 private detail", tags:["夕阳"] };
    asset.publication.version.digest = assetFixtureHash(asset.manifest);
  });
  try {
    const active = new AbortController().signal, id = `task_session_${"d".repeat(26)}`;
    await new FileAssetCatalogStore(fixture.root).select(fixture.publication, fixture.fixture.manifest, 0, active);
    const sourceRoot = (await fixture.publications.loadLocation(fixture.publication.version)).binding;
    let revoked = false;
    const host = directory.createManagedAssetDirectory({ root: fixture.root, packages: fixture.reader, admit: async request => {
      if (revoked) throw Error("asset_source_scope_denied");
      return { task_session_id: request.session_id, source_scopes: [{ kind: "global" }], authority_digest: "a".repeat(64), ...(request.read_version ? { source_root: sourceRoot } : {}) };
    } });
    expect(await host.query(id, { schema_version: 1, limit: 4, cursor: null, required_views: [] }, active)).toMatchObject({ items: [{ version: fixture.publication.version, selected: true, availability: "available" }] });
    const search = {schema_version:1 as const, name:"sunset beach", match:"semantic" as const, limit:4, cursor:null, required_views:[]};
    const page = await host.query(id, search, active);
    expect(page.items).toMatchObject([{version:fixture.publication.version, match:{terms:expect.arrayContaining(["海滩","夕阳"])}}]);
    expect(JSON.stringify(page)).not.toContain("private detail");
    expect((await host.query(id,{...search,match:"literal"},active)).items).toEqual([]);
    let reads = 0;
    const changing = directory.createManagedAssetDirectory({ root: fixture.root, packages: fixture.reader, admit: async request => ({ task_session_id: request.session_id, source_scopes: [{ kind: "global" }], authority_digest: (++reads > 1 ? "b" : "a").repeat(64), ...(request.read_version ? { source_root: sourceRoot } : {}) }) });
    await expect(changing.query(id, { schema_version: 1, limit: 4, cursor: null, required_views: [] }, active)).rejects.toThrow("asset_directory_authority_changed");
    revoked = true;
    await expect(host.query(id, search, active)).rejects.toThrow("asset_source_scope_denied");
    await expect(host.query(id, { schema_version: 1, limit: 4, cursor: null, required_views: [] }, active)).rejects.toThrow("asset_source_scope_denied");
  } finally { await fixture.native.nativeSource.dispose(); await rm(fixture.root, { recursive: true, force: true }); }
});

it("reports an admitted asset with an unavailable root without blocking the directory", async () => {
  const fixture = await publishedAssetFixture();
  try {
    const signal = new AbortController().signal;
    await new FileAssetCatalogStore(fixture.root).select(fixture.publication, fixture.fixture.manifest, 0, signal);
    const host = directory.createManagedAssetDirectory({
      root: fixture.root, packages: fixture.reader,
      admit: async request => ({
        task_session_id: request.session_id, source_scopes: [{ kind: "global" }], authority_digest: "a".repeat(64),
        ...(request.read_version ? { source_root_unavailable: true } : {}),
      }),
    });
    expect(await host.query(`task_session_${"d".repeat(26)}`, { schema_version: 1, limit: 4, cursor: null, required_views: [] }, signal))
      .toMatchObject({ items: [{ version: fixture.publication.version, availability: "root-unbound", adoptable: false }] });
  } finally { await fixture.native.nativeSource.dispose(); await rm(fixture.root, { recursive: true, force: true }); }
});

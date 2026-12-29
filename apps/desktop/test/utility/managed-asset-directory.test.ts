import { expect, it, vi } from "vitest";
import { rm } from "node:fs/promises";
import { assetFixtureHash } from "../../../../packages/application/test/asset-adoption-fixture.js";
import { FileAssetCatalogStore, FileAssetPublicationStore, FileAssetReferenceStore } from "@onepix/persistence";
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

it("[agent-perf] shares one verified catalog across fallback terms only within a single admitted discovery", async () => {
  const fixture = await publishedAssetFixture(asset => {
    asset.manifest.metadata = { description: "海滩 private detail", tags:["夕阳"] };
    asset.publication.version.digest = assetFixtureHash(asset.manifest);
  });
  try {
    const signal = new AbortController().signal, id = `task_session_${"d".repeat(26)}`;
    const catalog = new FileAssetCatalogStore(fixture.root);
    await catalog.select(fixture.publication, fixture.fixture.manifest, 0, signal);
    const sourceRoot = (await fixture.publications.loadLocation(fixture.publication.version)).binding;
    const retained = vi.spyOn(FileAssetPublicationStore.prototype, "listRetainedByScope");
    const rebuild = vi.spyOn(FileAssetCatalogStore.prototype, "rebuild");
    const calls:string[]=[];
    let revokeAfterRead=false;
    const host=directory.createManagedAssetDirectory({root:fixture.root,packages:fixture.reader,admit:async request=>{
      calls.push(request.read_version?"version":"scope");
      return {task_session_id:request.session_id,source_scopes:[{kind:"global"}],
        authority_digest:(revokeAfterRead && calls.includes("version") && !request.read_version?"b":"a").repeat(64),
        ...(request.read_version?{source_root:sourceRoot}:{})};
    }});
    const base={schema_version:1 as const,limit:4,cursor:null,required_views:[]};
    const terms=[{...base,name:"unrelated-nomatch",match:"semantic" as const},{...base,name:"sunset beach",match:"semantic" as const},base];
    const found=await host.queryFirst(id,terms,signal);
    expect(found).toMatchObject({scopes:[{kind:"global"}],index:1,page:{items:[{version:fixture.publication.version,availability:"available"}]}});
    expect(JSON.stringify(found)).not.toContain("private detail");
    expect(retained).toHaveBeenCalledTimes(1);
    expect(rebuild).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["scope","scope","version","scope"]);
    calls.length=0;
    revokeAfterRead=true;
    await expect(host.queryFirst(id,terms,signal)).rejects.toThrow("asset_directory_authority_changed");
    expect(retained).toHaveBeenCalledTimes(2);
    expect(rebuild).toHaveBeenCalledTimes(2);
    calls.length=0;
    const aborted = new AbortController(); aborted.abort();
    await expect(host.queryFirst(id,terms,aborted.signal)).rejects.toThrow();
    expect(calls).toEqual([]);
  } finally { vi.restoreAllMocks(); await fixture.native.nativeSource.dispose(); await rm(fixture.root, {recursive:true,force:true}); }
});

it("[agent-perf] skips redundant deletion probes for projected versions while still checking the manifest", async () => {
  const fixture=await publishedAssetFixture();
  try {
    const signal=new AbortController().signal, catalog=new FileAssetCatalogStore(fixture.root);
    const row={publication:fixture.publication,manifest:fixture.fixture.manifest};
    await catalog.select(row.publication,row.manifest,0,signal);
    const deletion=vi.spyOn(FileAssetReferenceStore.prototype,"deletion");
    await catalog.rebuild(row.publication.version.scope,[row,row],signal);
    expect(deletion).not.toHaveBeenCalled();
    await expect(catalog.rebuild(row.publication.version.scope,[{...row,manifest:{...row.manifest,name:"tampered"}}],signal)).rejects.toThrow("asset_catalog_manifest_mismatch");
  } finally { vi.restoreAllMocks(); await fixture.native.nativeSource.dispose(); await rm(fixture.root, {recursive:true,force:true}); }
});

it("[agent-perf] scans publications once for multiple admitted scopes without loading foreign receipts", async () => {
  const fixture=await publishedAssetFixture();
  try {
    const id=`task_session_${"d".repeat(26)}`;
    const query={schema_version:1 as const,limit:4,cursor:null,required_views:[]};
    const signal=new AbortController().signal;
    const scopes=["a","b"].map(code=>({kind:"project" as const,project_id:`project_${code.repeat(26)}`}));
    const publications=FileAssetPublicationStore.prototype;
    const scan=vi.spyOn(publications as unknown as {scanRecords:()=>Promise<unknown>},"scanRecords");
    const load=vi.spyOn(publications,"load");
    const host=directory.createManagedAssetDirectory({root:fixture.root,packages:fixture.reader,
      admit: async request=>({task_session_id:request.session_id,source_scopes:scopes,authority_digest:"a".repeat(64)})});
    expect((await host.query(id,query,signal)).items).toEqual([]);
    expect(load).not.toHaveBeenCalled();
    expect(scan).toHaveBeenCalledTimes(1);
    expect((await host.query(id,query,signal)).items).toEqual([]);
    expect(scan).toHaveBeenCalledTimes(2);
  } finally { vi.restoreAllMocks(); await fixture.native.nativeSource.dispose(); await rm(fixture.root, {recursive:true,force:true}); }
});

import {expect,it,vi} from "vitest";
import {mkdtemp,realpath} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {creationAssetReferenceKey} from "@onepix/domain";
import {AssetCatalogService} from "@onepix/application";
import {FileAssetCatalogStore} from "@onepix/persistence";
import {AssetCatalogOwner} from "../../../../packages/node-engine/src/internal/utility/assets/catalog-owner.js";
import {assetAdoptionFixture,assetFixtureHash} from "../../../../packages/application/test/asset-adoption-fixture.js";
import {publishedAssetFixture} from "../../../../packages/persistence/test/asset-publication-fixture.js";
const signal=new AbortController().signal;
it("merges exact cross-project references without opening sibling, substituted, or superseding versions",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-manual-catalog-"))),store=new FileAssetCatalogStore(root);
 const local=assetAdoptionFixture({kind:"global"}),foreign=assetAdoptionFixture({kind:"project",project_id:`project_${"p".repeat(26)}`});
 const siblingManifest={...foreign.manifest,asset:{...foreign.manifest.asset,asset_id:"sibling"}};
 const sibling={...foreign.publication,version:{...siblingManifest.asset,digest:assetFixtureHash(siblingManifest)}};
 await store.select(local.publication,local.manifest,0,signal);
 await store.select(foreign.publication,foreign.manifest,0,signal);
 await store.select(sibling,siblingManifest,1,signal);
 const publication=vi.fn(async version=>version.scope.kind==="global"?local.publication:foreign.publication);
 const owner=new AssetCatalogOwner({store,scopes:async()=>[{kind:"global"}],publication,status:async()=>({status:"available"}),assessment:async()=>"unassessed"});
 const version=foreign.publication.version,query={schema_version:1 as const,name:"Cup",limit:1,cursor:null,required_views:[]};
 const selected=new AssetCatalogService(owner,[local.publication.version,version]);
 const first=await selected.query(query,signal);
 expect(first.cursor).not.toBeNull();
 const next=await selected.query({...query,cursor:first.cursor},signal);
 expect(next.cursor).toBeNull();
 expect([...first.items,...next.items].map(row=>row.version)).toEqual(expect.arrayContaining([version,local.publication.version]));
 expect(publication).toHaveBeenCalledTimes(2);
 expect(publication).not.toHaveBeenCalledWith(sibling.version);
 const automatic=new AssetCatalogService(owner);
 await expect(automatic.query({...query,cursor:first.cursor},signal)).rejects.toThrow("asset_catalog_cursor_changed");
 const changed=new AssetCatalogService(owner,[{...version,digest:"0".repeat(64)}]);
 for(const service of [automatic,changed]){
  const page=await service.query({...query,limit:50},signal);
  expect(page.items.map(item=>item.version)).toEqual([local.publication.version]);
 }
 const metadata=new Map([version,sibling.version].map(ref=>[creationAssetReferenceKey(ref),{tags:["海边"]}]));
 const semantic=new AssetCatalogService(owner,[version],metadata);
 const byMeaning={...query,name:"beach",match:"semantic" as const};
 expect((await semantic.query(byMeaning,signal)).items).toMatchObject([{version,match:{terms:["海边"]}}]);
 expect((await new AssetCatalogService(owner,[],metadata).query(byMeaning,signal)).items).toEqual([]);
 expect(publication).not.toHaveBeenCalledWith(sibling.version);
 await expect(semantic.query({...byMeaning,cursor:first.cursor},signal)).rejects.toThrow("asset_catalog_cursor_changed");
 const updated={...foreign.manifest,asset:{...foreign.manifest.asset,revision:version.revision+1}};
 await store.select({...foreign.publication,version:{...updated.asset,digest:assetFixtureHash(updated)}},updated,2,signal);
 expect((await selected.query({...query,limit:50},signal)).items.map(row=>row.version)).toEqual([local.publication.version]);
});

it("catalog never leaks other projects or merges duplicate names and pages item 51",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-catalog-"))),store=new FileAssetCatalogStore(root),projectA={kind:"project" as const,project_id:`project_${"a".repeat(26)}`},projectB={kind:"project" as const,project_id:`project_${"b".repeat(26)}`};
 const publications=new Map<string,ReturnType<typeof assetAdoptionFixture>["publication"]>();
 for(let index=0;index<52;index++){
  const fixture=assetAdoptionFixture(index===51?projectB:projectA),manifest={...fixture.manifest,asset:{...fixture.manifest.asset,asset_id:`asset_${index}`}},publication={...fixture.publication,version:{...manifest.asset,digest:assetFixtureHash(manifest)}};
  publications.set(publication.version.digest,publication);await store.select(publication,manifest,index===51?0:index,signal);
 }
 const scopes=vi.fn(async()=>[projectA]),verify=vi.fn(async version=>{const publication=publications.get(version.digest);if(!publication)throw Error("missing_publication");return publication;});
 const owner=new AssetCatalogOwner({store,scopes,publication:verify,status:async()=>({status:"available" as const}),assessment:async()=>"unassessed" as const});
 const service=new AssetCatalogService(owner);
 const page=await service.query({schema_version:1,name:"Cup",limit:50,cursor:null,required_views:[]},signal);
 expect(page.items).toHaveLength(50);expect(page.cursor).not.toBeNull();expect(page.items.every(item=>item.version.scope.kind==="project"&&item.version.scope.project_id===projectA.project_id)).toBe(true);
 expect(new Set(page.items.map(item=>item.version.asset_id)).size).toBe(50);expect(page.items[0]?.assessment).toBe("unassessed");
 const next=await service.query({schema_version:1,name:"Cup",limit:50,cursor:page.cursor,required_views:[]},signal);expect(next.items).toHaveLength(1);
 await expect(service.query({schema_version:1,name:"changed",limit:50,cursor:page.cursor,required_views:[]},signal)).rejects.toThrow("asset_catalog_cursor_changed");
 expect(scopes).toHaveBeenCalled();
});
it("a catalog projection never establishes publication authority and real published packages are independently checked",async()=>{
 const t=await publishedAssetFixture(),store=new FileAssetCatalogStore(t.root);
 await store.select(t.publication,t.fixture.manifest,0,signal);
 const owner=new AssetCatalogOwner({store,scopes:async()=>[{kind:"global"}],publication:version=>t.publications.findPublication(version),status:async version=>{await t.reader.verifyPublication(await t.publications.findPublication(version),signal);return{status:"available"};},assessment:async()=>"unassessed"});
 const page=await new AssetCatalogService(owner).query({schema_version:1,limit:50,cursor:null,required_views:["front","back"]},signal);
 expect(page.items[0]).toMatchObject({exists:true,views_complete:false,adoptable:true,assessment:"unassessed",selected:true});
 const changed={...t.fixture.manifest,asset:{...t.fixture.manifest.asset,asset_id:"unpublished"}};
 const forged={...t.publication,version:{...t.publication.version,asset_id:"unpublished",digest:assetFixtureHash(changed)}};
 await store.select(forged,changed,1,signal);
 const result=await new AssetCatalogService(owner).query({schema_version:1,limit:50,cursor:null,required_views:[]},signal);
 expect(result.items.some(item=>item.version.asset_id==="unpublished")).toBe(false);
});

it("rebuild indexes only retained publication proofs and never invents the selected revision",async()=>{
 const t=await publishedAssetFixture(),store=new FileAssetCatalogStore(t.root),rows=await t.publications.listRetained({kind:"global"});
 expect(rows).toHaveLength(1);await store.rebuild({kind:"global"},rows,signal);
 const first=await store.list({kind:"global"});expect(first.entries[0]?.selected).toBe(false);expect(first.revision).toBe(0);
 await store.rebuild({kind:"global"},await t.publications.listRetained({kind:"global"}),signal);
 expect((await store.list({kind:"global"})).revision).toBe(first.revision);
 await expect(store.select(t.publication,t.fixture.manifest,0,signal)).resolves.toBeUndefined();
});

it("bounds record enumeration before parsing publication bodies",async()=>{
 const t=await publishedAssetFixture(),parse=vi.fn(()=>{throw Error("body_must_not_be_read");});
 const {listAgentRecords}=await import("../../../../packages/persistence/src/agent-record-file.js");
 await expect(listAgentRecords(t.root,"asset-publications-v1",parse,()=>"unused",undefined,undefined,1)).rejects.toThrow("record_list_limit");
 expect(parse).not.toHaveBeenCalled();
});

it("only offers current selected revisions and checks exact head atomically before edits",async()=>{
 const t=await publishedAssetFixture(),store=new FileAssetCatalogStore(t.root);
 await store.select(t.publication,t.fixture.manifest,0,signal);
 const manifest={...t.fixture.manifest,asset:{...t.fixture.manifest.asset,revision:2}},publication={...t.publication,operation_id:"edited",version:{...manifest.asset,digest:assetFixtureHash(manifest)}};
 await store.select(publication,manifest,1,signal,t.publication.version);
 const owner=new AssetCatalogOwner({store,scopes:async()=>[{kind:"global"}],publication:async version=>version.revision===1?t.publication:publication,status:async()=>({status:"available"}),assessment:async()=>"unassessed"});
 expect((await new AssetCatalogService(owner).query({schema_version:1,limit:50,cursor:null,required_views:[]},signal)).items.map(item=>item.version.revision)).toEqual([2]);
 const stale={...manifest,asset:{...manifest.asset,revision:3}},stalePublication={...publication,operation_id:"stale",version:{...stale.asset,digest:assetFixtureHash(stale)}};
 await expect(store.select(stalePublication,stale,2,signal,t.publication.version)).rejects.toThrow("asset_catalog_head_conflict");
 expect((await store.list({kind:"global"})).entries.find(entry=>entry.selected)?.version).toEqual(publication.version);
});

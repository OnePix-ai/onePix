import {it,expect} from "vitest";
import {rm} from "node:fs/promises";
import {FileAssetCatalogStore} from "../src/asset-catalog-store.js";
import {FileAssetReferenceStore} from "../src/asset-reference-store.js";
import {publishedAssetFixture,seedNativeAssetIntent} from "./asset-publication-fixture.js";
import {AssetRetentionOwner} from "../../node-engine/src/internal/utility/assets/retention-owner.js";
it("blocks all new references and catalog resurrection after the logical asset deletion fence",async()=>{
 const t=await publishedAssetFixture();try{
 const catalog=new FileAssetCatalogStore(t.root),signal=new AbortController().signal;await catalog.select(t.publication,t.fixture.manifest,0,signal);
 const edge={id:"live_old_version",from:{kind:"work" as const,id:"work",scope:{kind:"global" as const},task_id:t.fixture.request.target_task_id},to:t.publication.version,relation:"selected" as const};await t.references.addEdges([edge]);
 await expect(t.references.beginDeletion(t.publication.version,"delete_one",async()=>undefined)).rejects.toThrow("referenced");
 await t.references.unregisterTask(edge.from.task_id);const receipt=await t.references.beginDeletion(t.publication.version,"delete_one",async()=>undefined);expect(receipt.operation_id).toBe("delete_one");
 await expect(t.references.addEdges([{...edge,id:"new_reference"}])).rejects.toThrow("deleted");await expect(catalog.select(t.publication,t.fixture.manifest,1,signal)).rejects.toThrow("deleted");
 await catalog.removeAsset(t.publication.version,signal);await catalog.rebuild({kind:"global"},[{publication:t.publication,manifest:t.fixture.manifest}],signal);expect((await catalog.list({kind:"global"})).entries).toEqual([]);
 expect(await new FileAssetReferenceStore(t.root).beginDeletion(t.publication.version,"delete_one",async()=>undefined)).toEqual(receipt);
 }finally{await rm(t.root,{recursive:true,force:true});}
},60_000);
it.each(["retired", "managed", "unrelated", "invalid-root"] as const)("checks an interrupted derived publication before deleting its source (%s)", async mode => {
 const t = await publishedAssetFixture();
 try {
  const { NativeMaterialLifecycle } = await import("../../node-engine/src/internal/utility/assets/material-lifecycle.js");
  const { FileMaterialManagementStore } = await import("../src/material-management-store.js");
  const { assetFixtureHash } = await import("../../application/test/asset-adoption-fixture.js");
  const { nativeAssetPayloadDigest } = await import("../../node-engine/src/internal/utility/assets/publication-owner.js");
  const signal = new AbortController().signal, catalog = new FileAssetCatalogStore(t.root);
  await catalog.select(t.publication, t.fixture.manifest, 0, signal);
  const version = t.publication.version, scope = version.scope;
  const parent = (await t.publications.load(t.publication.operation_id))!.intent;
  const manifest = {
   ...parent.manifest, asset: { ...parent.manifest.asset, asset_id: "derived_material" },
   derived_from: mode === "unrelated" ? { ...version, asset_id: "other_source" } : version,
  };
  const request = {
   schema_version: 1 as const, operation_id: "interrupted_derived_publication", source_task_id: parent.source_task_id,
   source_work: parent.source_work, manifest, target_scope: scope, expected_catalog_revision: 1,
  };
  const binding = await t.managedStorage.binding(scope);
  const legacyBinding = { ...parent.root_binding, root_id: mode === "invalid-root" ? "root_unknown" : "root_global" };
  const intent = {
   ...parent, operation_id: request.operation_id, publication_task_id: `task_${"7".repeat(26)}`,
   version: { ...manifest.asset, digest: assetFixtureHash(manifest) }, manifest, expected_catalog_revision: 1,
   request_digest: assetFixtureHash(request), payload_digest: nativeAssetPayloadDigest(manifest),
   root_binding: mode === "managed" ? binding : legacyBinding,
  };
  if (mode === "managed") await t.publications.createIntent(intent);
  else await seedNativeAssetIntent(t.root, intent);
  // commitReceipt records this edge before its final publication record.
  await t.references.addEdges([{
   id: `ref_${assetFixtureHash({ operationId: intent.operation_id, relation: "derived" }).slice(0, 40)}`,
   from: { kind: "derived-version", id: intent.operation_id, scope }, to: version, relation: "derived",
  }]);
  const lifecycle = new NativeMaterialLifecycle({
   root: t.root, store: new FileMaterialManagementStore(t.root), packages: t.reader, workspaces: t.workspaces,
   rootBinding: async () => binding,
   cleanup: {
    prepare: async () => ({ artifact_root_identity: binding.identity, source_operations: [], files: [] }),
    remove: async () => undefined,
   },
  });
  const retired = mode === "retired", operation_id = `material_operation_${"7".repeat(32)}`;
  expect(await lifecycle.impact(scope, version.asset_id, signal)).toMatchObject({ deletable: retired, dependency_count: retired ? 0 : 1 });
  const result = await lifecycle.execute({ kind: "delete", operation_id, version }, {
   actor: "user", task_scope: scope, operation_id: "delete_source", timestamp: "2026-10-20T00:00:00.000Z",
  }, signal, async () => undefined);
  expect(result.kind).toBe(retired ? "deleted" : "impact");
  expect((await t.references.deletion(version))?.operation_id).toBe(retired ? operation_id : undefined);
 } finally { await rm(t.root, { recursive: true, force: true }); }
}, 60_000);
it("unregisters active edges only after successful history removal, retaining protection on failure",async()=>{
 const t=await publishedAssetFixture();try{
 const task=t.fixture.request.target_task_id;await t.references.addEdges([{id:"live_task",from:{kind:"task-snapshot",id:"snapshot",scope:{kind:"global"},task_id:task},to:t.publication.version,relation:"snapshot"}]);
 const retention=new AssetRetentionOwner({references:t.references,publications:t.publications,closure:t.reader}),signal=new AbortController().signal;
 await expect(retention.withHistoryDeletion(task,signal,async()=>{throw Error("index removal failed");})).rejects.toThrow();expect((await t.references.forTask(task)).length).toBe(1);
 await retention.withHistoryDeletion(task,signal,async()=>"committed");expect(await t.references.forTask(task)).toEqual([]);expect((await t.references.forVersion(t.publication.version)).filter(e=>e.relation==="publication").length).toBe(2);
 }finally{await rm(t.root,{recursive:true,force:true});}
},60_000);
it("serializes deletion with an in-flight publication and rechecks a new consumer under the same protection",async()=>{
 const t=await publishedAssetFixture();try{
 const catalog=new FileAssetCatalogStore(t.root),signal=new AbortController().signal;await catalog.select(t.publication,t.fixture.manifest,0,signal);
 let enter!:()=>void,release!:()=>void;const entered=new Promise<void>(r=>{enter=r;}),released=new Promise<void>(r=>{release=r;});
 const active=t.publications.withPublication({schema_version:1,operation_id:"active_publication",source_task_id:t.publication.source_task_id,source_work:t.publication.source_work,manifest:t.fixture.manifest,target_scope:{kind:"global"},expected_catalog_revision:1},async()=>{enter();await released;await t.references.addEdges([{id:"new_consumer_before_delete",from:{kind:"work",id:"new_work",scope:{kind:"global"},task_id:t.fixture.request.target_task_id},to:t.publication.version,relation:"selected"}]);});
 await entered;let settled=false;const deletion=t.references.beginDeletion(t.publication.version,"delete_race",async()=>undefined).then(()=>{settled=true;return"deleted";},error=>{settled=true;return(error as Error).message;});await new Promise(r=>setTimeout(r,25));expect(settled).toBe(false);release();await active;expect(await deletion).toBe("asset_referenced");expect(await t.references.deletion(t.publication.version)).toBeUndefined();
 }finally{await rm(t.root,{recursive:true,force:true});}
},60_000);
it.each([true,false])("uses only current pending publications as deletion blockers (managed: %s)",async managed=>{
 const t=await publishedAssetFixture();try{
 const {NativeMaterialLifecycle}=await import("../../node-engine/src/internal/utility/assets/material-lifecycle.js"),{FileMaterialManagementStore}=await import("../src/material-management-store.js"),{assetFixtureHash}=await import("../../application/test/asset-adoption-fixture.js");
 const signal=new AbortController().signal,catalog=new FileAssetCatalogStore(t.root);await catalog.select(t.publication,t.fixture.manifest,0,signal);const state=(await t.publications.load(t.publication.operation_id))!,request={schema_version:1 as const,operation_id:"unresolved_publication",source_task_id:t.publication.source_task_id,source_work:t.publication.source_work,manifest:t.fixture.manifest,target_scope:t.publication.version.scope,expected_catalog_revision:1};
 const binding=await t.managedStorage.binding(t.publication.version.scope);
 const intent={...state.intent,operation_id:request.operation_id,publication_task_id:`task_${"7".repeat(26)}`,expected_catalog_revision:1,request_digest:assetFixtureHash(request),root_binding:managed?binding:t.publication.root_binding};
 if(managed)await t.publications.createIntent(intent);
 else await seedNativeAssetIntent(t.root,intent);
 expect((await t.publications.load(intent.operation_id))?.intent).toEqual(intent);
 const lifecycle=new NativeMaterialLifecycle({root:t.root,store:new FileMaterialManagementStore(t.root),packages:t.reader,workspaces:t.workspaces,rootBinding:async()=>binding,cleanup:{prepare:async()=>{throw Error("must not clean pending publication");},remove:async()=>{throw Error("must not clean pending publication");}}});
 expect(await lifecycle.impact({kind:"global"},t.publication.version.asset_id,signal)).toMatchObject({deletable:!managed,dependency_count:managed?1:0});
 const result=t.references.beginDeletion(t.publication.version,"delete_after_abandonment",async()=>undefined);
 if(managed)await expect(result).rejects.toThrow("asset_publication_pending");
 else await expect(result).resolves.toMatchObject({operation_id:"delete_after_abandonment"});
 }finally{await rm(t.root,{recursive:true,force:true});}
},60_000);

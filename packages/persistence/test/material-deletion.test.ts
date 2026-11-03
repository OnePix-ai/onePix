import {it,expect} from "vitest";
import {rm} from "node:fs/promises";
import {FileAssetCatalogStore} from "../src/asset-catalog-store.js";
import {FileAssetReferenceStore} from "../src/asset-reference-store.js";
import {publishedAssetFixture} from "./asset-publication-fixture.js";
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
it("keeps unresolved original publication intents as deletion blockers even before a receipt is committed",async()=>{
 const t=await publishedAssetFixture();try{
 const {NativeMaterialLifecycle}=await import("../../node-engine/src/internal/utility/assets/material-lifecycle.js"),{FileMaterialManagementStore}=await import("../src/material-management-store.js"),{assetFixtureHash}=await import("../../application/test/asset-adoption-fixture.js");
 const signal=new AbortController().signal,catalog=new FileAssetCatalogStore(t.root);await catalog.select(t.publication,t.fixture.manifest,0,signal);const state=(await t.publications.load(t.publication.operation_id))!,request={schema_version:1 as const,operation_id:"unresolved_publication",source_task_id:t.publication.source_task_id,source_work:t.publication.source_work,manifest:t.fixture.manifest,target_scope:t.publication.version.scope,expected_catalog_revision:1};
 await t.publications.createIntent({...state.intent,operation_id:request.operation_id,publication_task_id:`task_${"7".repeat(26)}`,expected_catalog_revision:1,request_digest:assetFixtureHash(request)});
 const lifecycle=new NativeMaterialLifecycle({root:t.root,store:new FileMaterialManagementStore(t.root),packages:t.reader,workspaces:t.workspaces,rootBinding:async()=>t.publication.root_binding,cleanup:{prepare:async()=>{throw Error("must not clean pending publication");},remove:async()=>{throw Error("must not clean pending publication");}}});
 expect(await lifecycle.impact({kind:"global"},t.publication.version.asset_id,signal)).toMatchObject({deletable:false,dependency_count:1});
 }finally{await rm(t.root,{recursive:true,force:true});}
},60_000);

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

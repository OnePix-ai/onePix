import {expect,it} from "vitest";
import {access} from "node:fs/promises";
import {join} from "node:path";
import {AssetAdoptionService,AssetLifecycleService} from "@onepix/application";
import {FsHistoryDeletion,TaskResourceStore} from "../src/index.js";
import {FileAssetAdoptionStore} from "../src/asset-adoption-store.js";
import {AssetRetentionOwner} from "../../node-engine/src/internal/utility/assets/retention-owner.js";
import {DualScopeAssetAdoptionAuthority,NativeAssetAdoptionMaterializer} from "../../node-engine/src/internal/utility/assets/adoption-owner.js";
import {assetFixtureHash} from "../../application/test/asset-adoption-fixture.js";
import {publishedAssetFixture} from "./asset-publication-fixture.js";
const at="2026-10-20T00:00:00.000Z";
it("deletes generation history but protects the managed publication owner and adopts fresh references", async()=>{
 const test = await publishedAssetFixture(), signal = new AbortController().signal;
 const retention = new AssetRetentionOwner({references:test.references,publications:test.publications,closure:test.managedStorage.packages});
 const deletion = new FsHistoryDeletion(test.tasksRoot,{retention,index:{removeFromIndex:async()=>undefined}});
 await deletion.delete(test.publication.source_task_id,signal);
 await expect(deletion.delete(test.publication.publication_task_id,signal)).rejects.toMatchObject({cause:{message:"asset_retention_managed_owner"}});
 await expect(access(join(test.tasksRoot,test.publication.source_task_id))).rejects.toMatchObject({code:"ENOENT"});
 await expect(access(join(test.tasksRoot,test.publication.publication_task_id))).resolves.toBeUndefined();
 const manifest = await test.reader.open(test.publication,signal);
 expect(assetFixtureHash(manifest)).toBe(test.publication.version.digest);
 const request = {...test.fixture.request,target_scope:{kind:"global" as const}};
 await test.workspaces.create({schema_version:1,task_id:request.target_task_id,display_title:"Reuse after deletion",output_policy:"global",created_at:at,updated_at:at});
 await test.tasks.saveMetadata(request.target_task_id,{task_id:request.target_task_id,status:"pending",created_at:at,input:{}});
 const location = await test.publications.loadLocation(test.publication.version);
 const authority = new DualScopeAssetAdoptionAuthority({source:{authorize:async version=>({version,root_binding:location.binding,authorization_digest:"e".repeat(64)})},target:{authorize:async req=>({target_task_id:req.target_task_id,target_work:req.target_work,target_scope:req.target_scope,admission_digest:"f".repeat(64)})}});
 const resources = new TaskResourceStore(test.tasksRoot);
 const adopted = await new AssetAdoptionService({authority,store:new FileAssetAdoptionStore(test.root),source:{open:async()=>({manifest,publication:test.publication,location}),read:(_admission,entry,signal)=>test.reader.readEntry(test.publication,entry,signal)},target:new NativeAssetAdoptionMaterializer({resources,artifacts:test.artifacts,revalidate:(admission,signal)=>authority.revalidate(admission,signal)})}).adopt(request,signal);
 expect(adopted.version.digest).toBe(test.publication.version.digest);
 expect(adopted.publication_digest).toBe(assetFixtureHash(test.publication));
 expect(adopted.entries.every(entry=>entry.target.task_id===request.target_task_id)).toBe(true);
 const lifecycle = new AssetLifecycleService({references:test.references,authorize:async()=>undefined});
 await lifecycle.archive(test.publication.version);
 expect((await test.references.lifecycle(test.publication.version)).archived).toBe(true);
 expect((await test.reader.open(test.publication,signal)).asset.asset_id).toBe("cup");
 expect((await lifecycle.deletionImpact(test.publication.version)).length).toBeGreaterThan(0);
});
it("failed independent closure retention refuses history deletion without removing source media",async()=>{
 const test=await publishedAssetFixture(),signal=new AbortController().signal;
 const retention=new AssetRetentionOwner({references:test.references,publications:test.publications,closure:{verifyPublication:async()=>{throw Error("closure_unavailable");}}});
 const deletion=new FsHistoryDeletion(test.tasksRoot,{retention,index:{removeFromIndex:async()=>undefined}});
 await expect(deletion.delete(test.publication.source_task_id,signal)).rejects.toThrow();
 await expect(access(join(test.tasksRoot,test.publication.source_task_id))).resolves.toBeUndefined();
});

it("history protection serializes new reference registration across the deletion boundary", async () => {
 const test = await publishedAssetFixture(), signal = new AbortController().signal;
 let enter!: () => void, release!: () => void;
 const entered = new Promise<void>(resolve => { enter = resolve; });
 const released = new Promise<void>(resolve => { release = resolve; });
 const protectedOperation = test.references.withHistoryProtection(test.publication.source_task_id, signal, async () => { enter(); await released; });
 await entered;
 let registered = false;
 const registration = test.references.addEdges([{ id: "racing_ref", from: { kind: "work", id: "future_work", scope: { kind: "global" }, task_id: test.fixture.request.target_task_id }, to: test.publication.version, relation: "selected" }]).then(() => { registered = true; });
 await new Promise(resolve => setTimeout(resolve, 25));
 expect(registered).toBe(false);
 release(); await protectedOperation; await registration;
 expect((await test.references.forTask(test.fixture.request.target_task_id))[0]?.id).toBe("racing_ref");
});

it("atomically retains lifecycle receipts so a retried archive cannot undo a later restore", async()=>{
 const t=await publishedAssetFixture(),version=t.publication.version,admit=async()=>undefined;
 const first=await t.references.transitionLifecycle(version,{operation_id:"archive_one",request_digest:"a".repeat(64),expected_revision:0,archived:true},admit);
 expect(first).toEqual({before:{revision:0,archived:false},after:{revision:1,archived:true}});
 await t.references.transitionLifecycle(version,{operation_id:"restore_one",request_digest:"b".repeat(64),expected_revision:1,archived:false},admit);
 const {FileAssetReferenceStore}=await import("../src/asset-reference-store.js"),reopened=new FileAssetReferenceStore(t.root);
 expect(await reopened.transitionLifecycle(version,{operation_id:"archive_one",request_digest:"a".repeat(64),expected_revision:0,archived:true},admit)).toEqual(first);
 expect(await reopened.lifecycleReceipt(version,"archive_one","a".repeat(64))).toEqual(first);
 expect(await reopened.lifecycle(version)).toMatchObject({revision:2,archived:false});
 await expect(reopened.transitionLifecycle(version,{operation_id:"already_restored",request_digest:"f".repeat(64),expected_revision:2,archived:false},admit)).rejects.toThrow("asset_lifecycle_state_conflict");
 await expect(reopened.transitionLifecycle(version,{operation_id:"archive_stale",request_digest:"c".repeat(64),expected_revision:0,archived:true},admit)).rejects.toThrow("asset_lifecycle_revision_conflict");
 await expect(reopened.transitionLifecycle(version,{operation_id:"archive_one",request_digest:"d".repeat(64),expected_revision:2,archived:true},admit)).rejects.toThrow("asset_lifecycle_operation_conflict");
 await expect(reopened.transitionLifecycle(version,{operation_id:"revoked",request_digest:"e".repeat(64),expected_revision:2,archived:true},async()=>{throw Error("revoked");})).rejects.toThrow("revoked");
 expect(await reopened.lifecycle(version)).toMatchObject({revision:2,archived:false});
});

it("redacts foreign reference details in impact inspection without changing lifecycle",async()=>{
 const t=await publishedAssetFixture(),version=t.publication.version;
 await t.references.addEdges([{id:"hidden_reference",from:{kind:"work",id:"secret_work",scope:{kind:"project",project_id:`project_${"z".repeat(26)}`}},to:version,relation:"selected"}]);
 const lifecycle=new AssetLifecycleService({references:t.references,authorize:async()=>undefined,visibleScope:scope=>scope.kind==="global"});
 expect(await lifecycle.deletionImpact(version)).toEqual([{kind:"restricted"}]);
 expect(await t.references.lifecycle(version)).toEqual({revision:0,archived:false});
});

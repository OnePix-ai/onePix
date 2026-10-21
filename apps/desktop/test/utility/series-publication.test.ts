import {mkdtemp,realpath,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {FsArtifactStore,FsTaskStore,FsTaskWorkspaceStore,TaskResourceStore} from "@onepix/persistence";
import {NativeSeriesPlanStore} from "../../../../packages/node-engine/src/internal/utility/series/plan-store.js";
import {NativeProductionStageStore} from "../../../../packages/node-engine/src/internal/utility/short-drama/records.js";
import {seriesChildFixture} from "../../../../packages/application/test/series-child-fixture.js";
import {assetHostFixture} from "./asset-preparation-host-fixture.js";
import {productionValueDigest} from "@onepix/application";
it("accepts only independently retained native plans and never creates authority when reading imported JSON",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-series-plans-"))),signal=new AbortController().signal;
 try{const clock={now:()=>new Date("2026-10-21T00:00:00Z")},artifacts=new FsArtifactStore(join(root,"tasks"),clock),resources=new TaskResourceStore(join(root,"tasks")),seed=await assetHostFixture(),admission=seed.f.admission,fixture=await seriesChildFixture({task_id:admission.task_id}),stage=new NativeProductionStageStore({artifacts,admission,originalAdmission:async()=>admission}),store=new NativeSeriesPlanStore({task_id:admission.task_id,resources,stages:stage,authorize:async()=>{}});
 await new FsTaskStore(join(root,"tasks")).saveMetadata(admission.task_id,{task_id:admission.task_id,created_at:clock.now().toISOString(),status:"pending",input:{}});await new FsTaskWorkspaceStore(join(root,"tasks")).create({schema_version:1,task_id:admission.task_id,display_title:"Series",output_policy:"global",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()});const untrusted=await resources.putJson(admission.task_id,fixture.execution,signal);
 await expect(store.readOriginal(untrusted,signal)).rejects.toThrow("series_plan_native_proof");
 expect((await artifacts.list(admission.task_id)).length).toBe(0);
 const original=await store.retain(fixture.execution,signal);expect(await store.readOriginal(original.reference,signal)).toEqual(original);expect(await store.forNode("shared_assets",signal)).toEqual(original);
 const changed={...fixture.execution,requested_episode_ids:["E2"]};await expect(store.retain(changed,signal)).rejects.toThrow();expect((await store.readOriginal(original.reference,signal)).value.requested_episode_ids).toEqual(["E1","E2","E3"]);
 expect(original.reference.digest).toBe(await productionValueDigest(fixture.execution,true));
 }finally{await rm(root,{recursive:true,force:true});}
});
import {NativeSeriesDeliveryOwner} from "../../../../packages/node-engine/src/internal/utility/series/delivery-owner.js";
import {NativeProductionFiles} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {StandardArtifactManifestRegistry} from "../../../../packages/node-engine/src/internal/utility/standard/media-service.js";
import {seriesChildIdentity} from "@onepix/application";
import {artifactRefSchema,seriesRunJournalSchema,resourceRefSchema} from "@onepix/domain";
import {canonicalNativeManifestSha256} from "../../../../packages/node-engine/src/internal/native-fs-guard/protocol.js";
it("binds the delivery scope to the original root, retains partial publication, and rechecks real child receipts",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-series-delivery-"))),signal=new AbortController().signal;
 try{const clock={now:()=>new Date("2026-10-21T00:00:00Z")},artifacts=new FsArtifactStore(join(root,"tasks"),clock),resources=new TaskResourceStore(join(root,"tasks")),seed=await assetHostFixture(),task=seed.f.admission.task_id,f=await seriesChildFixture({task_id:task});
 await new FsTaskStore(join(root,"tasks")).saveMetadata(task,{task_id:task,created_at:clock.now().toISOString(),status:"running",input:{}});await new FsTaskWorkspaceStore(join(root,"tasks")).create({schema_version:1,task_id:task,display_title:"Series",output_policy:"project",project_id:f.execution.project_id,created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()});
 const files=new NativeProductionFiles({task_id:task,artifacts,resources,manifest:new StandardArtifactManifestRegistry(),admit:async()=>{}}),plan=await files.putJson(f.execution,signal),ids=await seriesChildIdentity(f.root.identity_digest,"episode_E2"),childRef=resourceRefSchema.parse({...plan,task_id:ids.task_id}),journalValue=seriesRunJournalSchema.parse({schema_version:1,id:"series_run",revision:0,series_id:"series_A",project_id:f.execution.project_id,root:f.root,plan,plan_digest:f.execution.digest,plans:[{reference:plan,digest:f.execution.digest}],active_media_node:null,cancelled:false,cancelled_episode_ids:[],nodes:[{...ids,id:"episode_E2",episode_id:"E2",pipeline_id:"short-drama",plan,request:plan,document:plan,input_snapshot:plan,status:"succeeded",cancel_requested:false,result:childRef}]}),journal=await files.putJson(journalValue,signal);
 let publications=0,publication:any,childChanged=false;
 const childOutput={final_video:artifactRefSchema.parse({schema_version:1,task_id:ids.task_id,id:`art_${"v".repeat(26)}`,kind:"video",digest:"a".repeat(64)}),thumbnail:artifactRefSchema.parse({schema_version:1,task_id:ids.task_id,id:`art_${"i".repeat(26)}`,kind:"image",digest:"b".repeat(64)}),publication:childRef,assessment:childRef,project_publication:childRef};
 const owner=new NativeSeriesDeliveryOwner({task_id:task,files,artifacts,authorize:async()=>{},scope:async()=>({series_id:"series_A",requested_episode_ids:["E2"]}),publisher:{complete:async()=>{publications++;const records=[...await artifacts.list(task)].sort((a,b)=>a.path<b.path?-1:1);publication={schema_version:1,state:"committed",task_id:task,output_owner_task_id:task,project_id:f.execution.project_id,expected_project_revision:0,expected_root_identity:`nfi1:darwin:${"1".repeat(16)}:${"2".repeat(16)}:${"3".repeat(32)}`,manifest_sha256:canonicalNativeManifestSha256(records.map((r,index)=>({index,relative_path:r.path,sha256:r.sha256,byte_count:r.size}))),artifact_count:records.length,total_bytes:records.reduce((s,r)=>s+r.size,0),attempt_id:"original",protocol_version:"2.0",slot:1,prepared_at:clock.now().toISOString(),updated_at:clock.now().toISOString()};}},intents:{load:async()=>publication},children:{read:async()=>{if(childChanged)throw Error("original child publication changed");return childOutput;}}} as ConstructorParameters<typeof NativeSeriesDeliveryOwner>[0]);
 await expect(owner.finalize({series_id:"series_A",requested_episode_ids:["E1"],journal,shared_assets:[]},signal)).rejects.toThrow("series_delivery_original_scope");expect(publications).toBe(0);
 const delivery=await owner.finalize({series_id:"series_A",requested_episode_ids:["E2"],journal,shared_assets:[]},signal);expect(delivery.status).toBe("complete");expect(delivery.product_acceptance).toBe("unassessed");expect(delivery.episodes[0]!.output?.final_video).toEqual(childOutput.final_video);await owner.verify(delivery,signal);childChanged=true;await expect(owner.verify(delivery,signal)).rejects.toThrow("original child publication changed");expect((await artifacts.list(task)).filter(r=>r.path==="series-manifest.v1.json")).toHaveLength(1);
 }finally{await rm(root,{recursive:true,force:true});}
});

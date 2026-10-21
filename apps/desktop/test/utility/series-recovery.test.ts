import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {seriesCreationDocumentSchema,resourceRefSchema} from "@onepix/domain";
import {creationAdmissionIdentity,creationAdmissionAuthorization} from "@onepix/agent-contracts";
import {productionValueDigest} from "@onepix/application";
import {seriesChildFixture} from "../../../../packages/application/test/series-child-fixture.js";
import {assetHostFixture} from "./asset-preparation-host-fixture.js";
import {NativeSeriesExecutionOwner} from "../../../../packages/node-engine/src/internal/utility/series/execution-owner.js";
it("recovers the same native child identity from a real persisted series journal",async()=>{
 const rootPath=await mkdtemp(join(tmpdir(),"onepix-series-owner-"));try{
 const seed=await assetHostFixture(),root=structuredClone(seed.f.admission);root.scope="project";root.project_id=`project_${"p".repeat(26)}`;root.document=seriesCreationDocumentSchema.parse({schema_version:2,work_kind:"series",id:"series_root_work",revision:0,brief:{title:"约定",objective:"三集",language:"zh"},resource_bindings:[],artifacts:[],series:{}});root.request={schema_version:1,pipeline_id:"series-production",pipeline_version:"1.0.0",input:{schema_version:1,series_id:"series_A",requested_episode_ids:["E1","E2","E3"],max_input_bytes:32768,repair_limits:{local:2,paid_rounds:0,media_nodes:3}}};root.input_digest=await productionValueDigest(root.request);root.identity_digest=await productionValueDigest(creationAdmissionIdentity(root));
 const f=await seriesChildFixture({task_id:root.task_id,operation_id:root.operation_id,identity_digest:root.identity_digest,admission_digest:await productionValueDigest(root),provider_snapshot_digest:root.provider_snapshot!.digest,allowance_owner_id:creationAdmissionAuthorization(root).parent_allowance.owner_id}),reference=await f.reference(f.execution),state=structuredClone(seed.f.state);state.document=root.document;state.session.scope="project";state.session.project_id=root.project_id;state.operations[0]!.capability="series-production";state.operations[0]!.input_digest=root.input_digest;state.operations[0]!.authorization=creationAdmissionAuthorization(root);state.parent_allowance=creationAdmissionAuthorization(root).parent_allowance;delete state.production_phase;let calls=0,accepted=false,settled=false;
 const result=(node:any)=>({status:"succeeded" as const,result:resourceRefSchema.parse({...reference,task_id:node.task_id})}),options={root:rootPath,task_id:root.task_id,entry:()=>({originalAdmission:async()=>root,sessions:{get:async()=>state}} as never),plans:{readOriginal:async()=>({reference,value:f.execution}),readJson:async(ref:any)=>ref.id===f.execution.nodes[0]!.request.id?f.request:f.document},children:{dispatch:async(_parent:any,node:any,derived:any)=>{expect(node.task_id).toBe(derived.task_id);calls++;accepted=true;throw Error("crash after original native acceptance");},lookup:async(_parent:any,node:any)=>settled?result(node):{status:"unknown" as const},recover:async(_parent:any,node:any)=>{expect(accepted).toBe(true);return result(node);},cancel:async()=>{}}};
 const first=await new NativeSeriesExecutionOwner(options).run(reference,new AbortController().signal);expect(first.kind).toBe("pending");settled=true;const resumed=await new NativeSeriesExecutionOwner(options).run(reference,new AbortController().signal);expect(resumed.kind).toBe("settled");expect(calls).toBe(1);expect(resumed.journal.nodes[0]!.task_id).toBe(first.journal.nodes[0]!.task_id);
 state.document={...state.document,revision:1};await expect(new NativeSeriesExecutionOwner(options).run(reference,new AbortController().signal)).rejects.toThrow("series_root_work_changed");expect(calls).toBe(1);
 }finally{await rm(rootPath,{recursive:true,force:true});}
});
it("does not treat a produced predecessor as verified quality or human acceptance",async()=>{
 const {defaultNativeSeriesDependency}=await import("../../../../packages/node-engine/src/internal/utility/series/execution-owner.js"),from={status:"succeeded",result:resourceRefSchema.parse({schema_version:1,task_id:`task_${"a".repeat(26)}`,id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)})} as never,signal=new AbortController().signal;
 expect((await defaultNativeSeriesDependency({from:"E1",to:"E2",kind:"quality"},from,{} as never,signal)).status).toBe("unknown");expect((await defaultNativeSeriesDependency({from:"E1",to:"E2",kind:"media"},from,{} as never,signal)).status).toBe("ready");
});

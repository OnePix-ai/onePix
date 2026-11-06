import {expect,it,vi} from "vitest";
import {artifactRefSchema,resourceRefSchema} from "@onepix/domain";
import {creationAdmissionIdentity} from "@onepix/agent-contracts";
import {imageBytes} from "../../../../packages/media/test/composition-fixture.js";
import {productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {NativeAssetPreparationHost} from "../../../../packages/node-engine/src/internal/utility/assets/preparation-services.js";
import {NativeDramaAssetOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/asset-owner.js";
import {dramaProductionHostFixture} from "./drama-production-host-fixture.js";
const signal=new AbortController().signal;
it("retains seven real reusable views and replays the original shared asset host without extra image calls",async()=>{
 const f=await dramaProductionHostFixture(),owner=new NativeDramaAssetOwner({...f.options,assets:new NativeAssetPreparationHost(f.f.hostOptions,f.f.lease as never)}),result=await owner.prepare(f.f.f.admission,signal);expect(result.packages.map(row=>row.package.view_set.views.length)).toEqual([3,3,1]);expect(f.f.submits()).toBe(7);expect(result.packages.every(row=>row.package.task_id===f.f.f.admission.task_id)).toBe(true);expect(await owner.prepare(f.f.f.admission,signal)).toEqual(result);expect(f.f.submits()).toBe(7);
 const view=result.packages[0]!.package.view_set.views[0]!,record=f.options.manifest.resolve(view.media)!;f.f.records.get(record.path)!.sha256="f".repeat(64);await expect(owner.prepare(f.f.f.admission,signal)).rejects.toThrow();expect(f.f.submits()).toBe(7);
});
it.each(["copy","dispatch"] as const)("rechecks source scope at native conditioning %s", async boundary => {
 const f=await dramaProductionHostFixture(),admission=f.f.f.admission,store=f.f.hostOptions.artifacts;
 if("kind"in admission.request)throw Error("native request required");
 const bytes=new Uint8Array(imageBytes([35,40,45],32,32)),originalTask=`task_${"o".repeat(26)}`;
 const record=await store.put({task_id:originalTask,path:"original-reference.png",kind:"image",bytes});
 const reference=artifactRefSchema.parse({schema_version:1,task_id:originalTask,id:`art_${"a".repeat(26)}`,kind:"image",digest:record.sha256});
 f.input.asset_preparation.plan.assets[0]!.nodes[0]!.reference_artifact=reference;
 admission.request.input=JSON.parse(JSON.stringify(f.input));
 admission.input_digest=productionDigest(admission.request);
 admission.identity_digest=productionDigest(creationAdmissionIdentity(admission));

 let revoked=false;
 const assertConditioningOwner=async()=>{if(revoked)throw Error("fixture_source_scope_revoked");};
 const proof={
  artifact:reference,record,media_type:"image/png",task_id:originalTask,work_id:f.input.work.id,scope:{kind:"global" as const},
  adoption_id:"adoption_original",entry_id:"media",receipt_digest:"a".repeat(64),
  adoption:resourceRefSchema.parse({schema_version:1,task_id:originalTask,id:`res_${"a".repeat(26)}`,digest:"b".repeat(64)}),
  version:{scope:{kind:"global" as const},asset_id:"reference",revision:0,digest:"c".repeat(64)},
 };
 const get=store.get.bind(store),retain=f.f.hostOptions.requests.retain.bind(f.f.hostOptions.requests);
 const getSpy=vi.spyOn(store,"get").mockImplementation(async (...args)=>{
  const result=await get(...args);if(boundary==="copy"&&args[1]===record.path)revoked=true;return result;
 });
 const retainSpy=vi.spyOn(f.f.hostOptions.requests,"retain").mockImplementation(async (...args)=>{
  await retain(...args);if(boundary==="dispatch")revoked=true;
 });
 try {
  const host=new NativeAssetPreparationHost({...f.f.hostOptions,sources:{
   verify:async()=>{},authorizeRedraw:async()=>{},
   conditioningReference:async()=>proof,assertConditioningOwner,
  }},f.f.lease as never);
  await expect(host.prepare(admission.task_id,{...f.input.asset_preparation,work:f.input.work},[],signal)).rejects.toThrow("fixture_source_scope_revoked");
  expect(f.f.submits()).toBe(0);
  expect(f.f.records.has(`production/media/${record.sha256}.png`)).toBe(boundary==="dispatch");
 } finally { getSpy.mockRestore();retainSpy.mockRestore(); }
});

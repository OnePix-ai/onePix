import {expect,it} from "vitest";
import {assetHostFixture} from "./asset-preparation-host-fixture.js";
import {NativeProductionStageStore} from "../../../../packages/node-engine/src/internal/utility/short-drama/records.js";
const signal=new AbortController().signal;
it("retains immutable original stage results for checkpoint recovery without another execution owner",async()=>{
 const f=await assetHostFixture(),options={artifacts:f.nativeOptions.artifacts,originalAdmission:f.nativeOptions.originalAdmission,admission:f.f.admission},store=new NativeProductionStageStore(options),payload={screenplay:{schema_version:1,id:`res_${"a".repeat(26)}`,task_id:f.f.admission.task_id,digest:"a".repeat(64)}};expect(await store.read("screenplay",signal)).toBeUndefined();await store.retain("screenplay",payload,signal);expect(await new NativeProductionStageStore(options).read("screenplay",signal)).toEqual(payload);await expect(store.retain("screenplay",{changed:true},signal)).rejects.toThrow("production_stage_conflict");
});
it("rejects foreign owners, arbitrary paths and changed original stage bytes",async()=>{
 const f=await assetHostFixture(),options={artifacts:f.nativeOptions.artifacts,originalAdmission:f.nativeOptions.originalAdmission,admission:f.f.admission},store=new NativeProductionStageStore(options);await expect(store.read("../screenplay",signal)).rejects.toThrow();await store.retain("assets",{packages:[]},signal);const row=f.records.get("production/stages/assets.json")!;row.sha256="f".repeat(64);await expect(store.read("assets",signal)).rejects.toThrow("production_stage_digest");await expect(new NativeProductionStageStore({...options,admission:{...f.f.admission,operation_id:"foreign"}}).read("assets",signal)).rejects.toThrow("production_stage_original_owner");
});

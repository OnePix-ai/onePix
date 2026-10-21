import {expect,it} from "vitest";
import {seriesChildFixture} from "./series-child-fixture.js";
import {deriveSeriesChildRequest,sealSeriesExecutionPlan} from "../src/series/child-admission.js";

it("parent_plan_uniquely_derives_child_requests",async()=>{
 const f=await seriesChildFixture(),child=await deriveSeriesChildRequest({plan:f.execution,node_id:"shared_assets",request:f.request,document:f.document});expect(child.task_id).toBe(f.identity.task_id);expect(child.request).toEqual(f.request);expect(child.allowance_owner_id).toBe(f.root.allowance_owner_id);
 for(const request of [{...f.request,pipeline_id:"standard"},{...f.request,input:{...f.request.input,image:{...f.request.input.image,selection:{...f.request.input.image.selection,model_id:"other"}}}},{...f.request,input:{...f.request.input,plan:{...f.request.input.plan,publish:true}}}])await expect(deriveSeriesChildRequest({plan:f.execution,node_id:"shared_assets",request,document:f.document})).rejects.toThrow();
 await expect(deriveSeriesChildRequest({plan:f.execution,node_id:"E4",request:f.request,document:f.document})).rejects.toThrow("series_child_node_missing");await expect(deriveSeriesChildRequest({plan:f.execution,node_id:"shared_assets",request:f.request,document:{...f.document,revision:1}})).rejects.toThrow("series_child_original_bytes");
 await expect(sealSeriesExecutionPlan({...f.execution,repair_limits:{local:2,paid_rounds:2,media_nodes:3}})).rejects.toThrow();
});
it("verifies the complete derived child projection rather than just its request label",async()=>{
 const f=await seriesChildFixture(),input={plan:f.execution,node_id:"shared_assets",request:f.request,document:f.document},child=await deriveSeriesChildRequest(input),{verifySeriesChildProof}=await import("../src/series/child-admission.js");await verifySeriesChildProof({expected:input,actual:child});await expect(verifySeriesChildProof({expected:input,actual:{...child,provider_snapshot_digest:"f".repeat(64)}})).rejects.toThrow("series_child_proof_mismatch");
});

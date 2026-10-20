import {expect,it} from "vitest";
import {creationDecisionSchema} from "../src/index.js";
import {assetWorkFixture} from "../../domain/test/production-work-fixture.js";
it("creation decisions explicitly use V2 and can carry a real asset work without video fields",()=>{
 expect(creationDecisionSchema.safeParse({schema_version:2,type:"revise_document",assistant_message:"更新物品视图计划",document:assetWorkFixture()}).success).toBe(true);
 expect(creationDecisionSchema.safeParse({schema_version:1,type:"revise_document",assistant_message:"旧信封",document:assetWorkFixture()}).success).toBe(false);
});
it("pins planning origins to V2 without admitting old work envelopes",async()=>{
 const {creationPlanningAttemptSchema}=await import("../src/index.js");
 const attempt={schema_version:2,operation_id:"plan_asset",task_session_id:`task_session_${"a".repeat(26)}`,scope:"global",document:assetWorkFixture(),input_revision:0,aggregate_revision:0,metadata_revision:0,resource_catalog_revision:0,journal_revision:null,request_digest:"a".repeat(64),created_at:"2026-10-20T00:00:00Z"};
 expect(creationPlanningAttemptSchema.safeParse(attempt).success).toBe(true);expect(creationPlanningAttemptSchema.safeParse({...attempt,schema_version:1}).success).toBe(false);
});

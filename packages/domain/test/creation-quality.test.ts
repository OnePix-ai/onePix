import {expect,it} from "vitest";
import * as domain from "../src/index.js";
import type {z} from "zod";

const report=()=>({subject:"video",schema_version:2,id:"quality_1",task_session_id:`task_session_${"a".repeat(26)}`,work:{id:"work",revision:3,digest:"a".repeat(64),render_input_digest:"b".repeat(64)},stage:"final",policy_version:"quality-v2",created_at:"2026-10-01T00:00:00.000Z",origin:{operation_id:"operation",admission_digest:"c".repeat(64),receipt:{schema_version:1,task_id:"task_quality",id:`res_${"b".repeat(26)}`,digest:"d".repeat(64)}},artifacts:[{schema_version:1,task_id:"task_quality",id:`art_${"c".repeat(26)}`,kind:"video",digest:"e".repeat(64)}],findings:[{id:"finding",category:"visual-content",source:"model-judgment",status:"concern",targets:[{kind:"shot",id:"shot_1"}],interval:{time_base:{numerator:1,denominator:30},start_pts:"0",end_pts:"30"},evidence:[],coverage:{kind:"sampled",examined_frames:1,total_frames:1800,samples:[{pts:"15",duration_ticks:"1",frame_index:15}],unobserved:true,truncated:false},uncertainty:"unknown",explanation:"One observed frame is dark; other frames were not assessed.",remedies:[]}]});
const schema=()=>{
 const value=(domain as unknown as {creationQualityReportSchema:z.ZodType}).creationQualityReportSchema;
 expect(value,"exact-work quality reports need a runtime schema").toBeDefined();
 return value;
};
it("retains exact work/output and sampled native interval without claiming whole-film success",()=>{
 expect(schema().parse(report())).toEqual(report());
});
it("rejects whole-coverage claims for partial samples and reversed native intervals",()=>{
 const value=report();value.findings[0]!.coverage.unobserved=false;
 expect(schema().safeParse(value).success).toBe(false);
 const reverse=report();reverse.findings[0]!.interval.start_pts="31";
 expect(schema().safeParse(reverse).success).toBe(false);
});
it("rejects model judgments labelled hard failures and pass with unavailable coverage",()=>{
 const value=report();value.findings[0]!.status="fail";
 expect(schema().safeParse(value).success).toBe(false);
 const absent=report() as any;absent.findings[0].coverage={kind:"unavailable",reason:"No vision capability"};absent.findings[0].status="pass";
 expect(schema().safeParse(absent).success).toBe(false);
});
it("retains stable role-qualified cue identities while rejecting path-like target values",()=>{
 expect(domain.creationQualityTargetSchema.parse({kind:"cue",id:"caption:shot_1"})).toEqual({kind:"cue",id:"caption:shot_1"});
 expect(domain.creationQualityCoverageSchema.parse({kind:"authored-text",examined_ids:["caption:shot_1"],expected_ids:["caption:shot_1"]}).kind).toBe("authored-text");
 expect(domain.creationQualityTargetSchema.safeParse({kind:"cue",id:"../foreign"}).success).toBe(false);
});

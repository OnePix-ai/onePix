import {expect,it} from "vitest";
import * as media from "../src/index.js";
const inspect=()=>{const value=(media as any).inspectDecodedLuminance;expect(value,"decoded frame quality must be measured below Agent").toBeTypeOf("function");return value;};
const clock=[{pts:"120",duration:"40"},{pts:"160",duration:"40"},{pts:"200",duration:"40"}];
const args=(bytes:Uint8Array)=>({bytes,clock,time_base:{numerator:1,denominator:1000},output_digest:"a".repeat(64),expected_frames:3,width:2,height:2});
it("reports intentional black and low-information intervals as concerns with exact native clock",()=>{
 const result=inspect()(args(Uint8Array.from([0,0,0,0,0,0,0,0,200,200,200,200])));
 expect(result.coverage).toEqual({kind:"full-decoded-clock",examined_frames:3,total_frames:3});
 expect(result.intervals).toEqual([{start_frame:0,end_frame:2,start_pts:"120",end_pts:"200",classification:"dark",status:"concern"},{start_frame:2,end_frame:3,start_pts:"200",end_pts:"240",classification:"low-information",status:"concern"}]);
 expect(result.output_digest).toBe("a".repeat(64));
});
it("does not flag a bounded high-information frame and refuses truncated decode instead of passing",()=>{
 const rich=Uint8Array.from([0,255,0,255,0,255,0,255,0,255,0,255]);
 expect(inspect()(args(rich)).intervals).toEqual([]);
 expect(()=>inspect()(args(rich.subarray(0,8)))).toThrow("Decoded visual coverage is incomplete");
 expect(()=>inspect()({...args(rich),clock:clock.slice(0,2)})).toThrow("Decoded visual coverage is incomplete");
});
it("refuses unordered native clock and unbounded decoded frame allocation",()=>{
 expect(()=>inspect()({...args(new Uint8Array(12)),clock:[clock[1],clock[0],clock[2]]})).toThrow("Decoded visual clock is invalid");
 expect(()=>inspect()({...args(new Uint8Array(12)),expected_frames:18001})).toThrow("Decoded visual inspection exceeds capacity");
});

import { expect, it } from "vitest";
import { frameCutInputSchema, frameCutPlan } from "../src/index.js";

const video = { schema_version:1, task_id:"task_origin", id:"res_"+"a".repeat(26), digest:"a".repeat(64) };
const clip = {shot_id:"14",take_id:"B",video,source_start_frame:0,duration_frames:264,audio:"original"};
const input = {episode_id:"E01",width:854,height:480,fps:{numerator:24,denominator:1},clips:[{...clip,shot_id:"13",duration_frames:120},clip]};
it("plans a half-open seam preview at the episode clock and a full cut using the same input",()=>{
  const sheet=frameCutInputSchema.parse(input);
  expect(frameCutPlan(sheet)).toMatchObject({render_frames:384,duration_frames:384,seams:[{frame:120,from:"13",to:"14"}]});
  expect(frameCutPlan({...sheet, range:{start_frame:72,end_frame:168}})).toMatchObject({render_frames:96,duration_frames:384});
});
it("rejects ambiguous selections, paths, invalid clocks, invalid preview ranges and excessive timeline size",()=>{
  for(const change of [
    {clips:[clip,clip]}, {clips:[{...clip,video:"../source.mp4"}]},
    {clips:[{...clip,audio:"mute",gain_db:0}]}, {width:851},
    {clips:[{...clip,duration_frames:7201}]}, {range:{start_frame:1,end_frame:385}},
    {range:{start_frame:1,end_frame:1}}, {output:"/tmp/output"},
  ]) expect(frameCutInputSchema.safeParse({...input,...change}).success).toBe(false);
});
it("keeps an opening, 17 selected takes, and the 14B cut on the 6,120-frame episode clock",()=>{
  const lengths=[1435,312,336,312,336,288,240,312,312,216,264,312,240,168,288,240,240,269];
  const clips=lengths.map((duration_frames,i)=>({...clip,shot_id:i===0?"intro":String(i+4),duration_frames}));
  const sheet=frameCutInputSchema.parse({...input,clips});
  const plan=frameCutPlan(sheet);
  expect(plan.duration_frames).toBe(6120);
  expect(plan.seams).toHaveLength(17);
  const seam=plan.seams.find(s=>s.to==="14")!;
  expect(seam.start_frame).toBe(seam.frame-48);
  expect(seam.end_frame).toBe(seam.frame+48);
  const range={start_frame:seam.start_frame,end_frame:seam.end_frame};
  expect(frameCutPlan(frameCutInputSchema.parse({...sheet,range})).render_frames).toBe(96);
});

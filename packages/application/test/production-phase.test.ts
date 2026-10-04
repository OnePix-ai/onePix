import { expect, it } from "vitest";
import * as app from "../src/creation/index.js";
import { creationFixture } from "./creation-fixture.js";
import { resourceRefSchema } from "@onepix/domain";

it("validates the canonical prepared work against the actual admitted shot clock before bulk can continue", async () => {
 const document=creationFixture(),ref=resourceRefSchema.parse({schema_version:1,id:`res_${"a".repeat(26)}`,task_id:"task_phase",digest:"a".repeat(64)});
 const input={schema_version:1 as const,task_id:"task_phase",pipeline_id:"standard" as const,context:{},title:document.brief.title,objective:document.brief.objective,output:document.brief.output,shots:document.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames})),narration_requested:true};
 const api=app as unknown as {DefaultProductionPhaseService:new(host:unknown)=>{prepare:(input:unknown,signal:AbortSignal)=>Promise<unknown>}};
 expect(api.DefaultProductionPhaseService).toBeTypeOf("function");
 const result={schema_version:1,phase_id:"phase_original",status:"unavailable",request_digest:"a".repeat(64),draft:document,draft_ref:ref,assessment_ref:ref,reason:"Preview renderer unavailable; authored storyboard retained",missing_audio:"Narration has not been synthesized"};
 const host={prepare:async()=>result,reconcile:async()=>undefined};
 expect(await new api.DefaultProductionPhaseService(host).prepare(input,new AbortController().signal)).toEqual(result);
 const wrong=structuredClone(document);wrong.shots[0]!.intent="Unreviewed replacement";
 await expect(new api.DefaultProductionPhaseService({...host,prepare:async()=>({...result,draft:wrong})}).prepare(input,new AbortController().signal)).rejects.toThrow(/canonical/u);
 const reordered=structuredClone(document);reordered.timeline.clips.reverse();
 await expect(new api.DefaultProductionPhaseService({...host,prepare:async()=>({...result,draft:reordered})}).prepare(input,new AbortController().signal)).rejects.toThrow(/order/u);
});

it("rejects a storyboard that drops an original source trim or locked source audio",async()=>{
 const document=creationFixture(),ref=resourceRefSchema.parse({schema_version:1,id:`res_${"a".repeat(26)}`,task_id:"task_phase",digest:"a".repeat(64)});
 const input={schema_version:1,task_id:"task_phase",pipeline_id:"standard",context:{},title:document.brief.title,objective:document.brief.objective,output:document.brief.output,narration_requested:false,shots:document.shots.map((shot,index)=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames,...(index===2?{source:{kind:"task-resource",ref},source_in_frame:30,source_audio:{gain:0.5,locked:true},visual_motion:{kind:"native_video"}}:{})}))};
 const result={schema_version:1,phase_id:"phase_original",status:"unavailable",request_digest:"a".repeat(64),draft:document,draft_ref:ref,assessment_ref:ref,reason:"No renderer"};
 const service=new app.DefaultProductionPhaseService({prepare:async()=>result as app.ProductionPhaseResult,reconcile:async()=>undefined});
 await expect(service.prepare(input as app.ProductionPhaseDraft,new AbortController().signal)).rejects.toThrow(/canonical.*source/u);
});

it("seals only actual authored cue identities, with title on its actual shot",()=>{
 const document=creationFixture();document.shots[1]!.caption="Second scene";
 const api=app as unknown as {productionPhaseTargets:(value:typeof document)=>{kind:string;id:string}[]};
 expect(api.productionPhaseTargets).toBeTypeOf("function");
 expect(api.productionPhaseTargets(document).filter(target=>target.kind==="cue")).toEqual([{kind:"cue",id:"title:shot_1"},{kind:"cue",id:"caption:shot_2"}]);
});

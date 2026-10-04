import {expect,it} from "vitest";
import {creationFixture} from "../../application/test/creation-fixture.js";
import {buildProductionPlan,defaultProductionPhasePolicy,productionPhaseTargets,canonicalCreationValue} from "@onepix/application";
import {createHash} from "node:crypto";
const digest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
it("joins real final sources to the sealed work with current text, original alternatives and locked logical selection",async()=>{
 const prepared=creationFixture();prepared.shots[0]!.locked.visual=true;prepared.shots[0]!.caption="Current caption";prepared.shots[1]!.caption="Original caption";
 const current=structuredClone(prepared);current.revision++;current.shots[1]!.intent="Latest feedback text";current.shots[1]!.caption="Latest caption";
 const policy=defaultProductionPhasePolicy(),canonical={schema_version:1 as const,task_id:"task_original",pipeline_id:"standard" as const,context:{},title:prepared.brief.title,objective:prepared.brief.objective,output:prepared.brief.output,narration_requested:false,shots:prepared.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames,source:{kind:"creation-work" as const,original:shot.selected_visual!,target:{role:"visual" as const,shot_id:shot.id}}}))};
 const plan=buildProductionPlan({phase_id:"phase_original",request_digest:digest("request"),checkpoint_digest:digest("checkpoint"),canonical,prepared,current,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:digest("request"),policy_digest:digest(policy),draft_digest:digest(prepared),targets:productionPhaseTargets(prepared)},parent_allowance_digest:digest("allowance"),feedback_event_ids:["feedback"]},digest);
 const raw=creationFixture();raw.id="generated_work";
 for(const artifact of raw.artifacts)if(artifact.kind!=="text")artifact.content={...artifact.content,task_id:"task_destination"};
 const api=await import("../src/final-production-work.js");expect(api.finalProductionWork).toBeTypeOf("function");
 const result=api.finalProductionWork(raw,plan);expect(result.id).toBe(current.id);expect(result.revision).toBe(current.revision+1);expect(result.shots[0]!.selected_visual).toEqual(current.shots[0]!.selected_visual);expect(result.shots[0]!.locked.visual).toBe(true);expect(result.shots[1]!.caption).toBe("Latest caption");expect(result.shots[1]!.intent).toBe("Latest feedback text");expect(result.shots[1]!.narration).toEqual({schema_version:1,parts:["A scene"]});expect(result.artifacts).toEqual(current.artifacts);
 expect(()=>api.finalProductionWork({...raw,shots:raw.shots.map((s,i)=>i?s:{...s,intent:"Stale text"})},plan)).toThrow("production_final_target_mismatch");
});

it("keeps one identical authenticated source copy reused by two original shots",async()=>{
 const prepared=creationFixture(),selected=prepared.shots[0]!.selected_visual!;
 prepared.shots[1]!.selected_visual=selected;prepared.timeline.clips[1]!.artifact=selected;
 const policy=defaultProductionPhasePolicy(),canonical={schema_version:1 as const,task_id:"task_original",pipeline_id:"standard" as const,context:{},title:prepared.brief.title,objective:prepared.brief.objective,output:prepared.brief.output,narration_requested:false,shots:prepared.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames,source:{kind:"creation-work" as const,original:shot.selected_visual!,target:{role:"visual" as const,shot_id:shot.id}}}))};
 const plan=buildProductionPlan({phase_id:"phase_shared",request_digest:digest("request"),checkpoint_digest:digest("checkpoint"),canonical,prepared,current:prepared,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:digest("request"),policy_digest:digest(policy),draft_digest:digest(prepared),targets:productionPhaseTargets(prepared)},parent_allowance_digest:digest("allowance"),feedback_event_ids:[]},digest);
 const raw=structuredClone(prepared);raw.artifacts=raw.artifacts.filter(artifact=>raw.shots.some(shot=>shot.selected_visual?.id===artifact.id));for(const shot of raw.shots)shot.candidates=[shot.selected_visual!];for(const artifact of raw.artifacts)if(artifact.kind!=="text")artifact.content={...artifact.content,task_id:"task_destination"};
 const {finalProductionWork}=await import("../src/final-production-work.js");const result=finalProductionWork(raw,plan);
 expect(result.shots.map(shot=>shot.selected_visual)).toEqual([selected,selected,prepared.shots[2]!.selected_visual]);expect(result.artifacts).toEqual(prepared.artifacts);
});

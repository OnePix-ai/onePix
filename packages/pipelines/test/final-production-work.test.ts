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

it.each(["real video","ordinary still","moving still","labelled storyboard"] as const)("retains canonical required motion only on a verified final native video (%s)",async kind=>{
 const visual="蓝色小风车立在春日草地，定格卡通质感，叶片缓转，镜头轻推。",prepared=creationFixture(),spoken="风车轻轻转。";
 prepared.shots[0]!.intent=visual;prepared.shots[0]!.visual_motion={kind:"still"};
 const preview=prepared.artifacts[0]!;if(preview.kind!=="image")throw Error("image fixture required");preview.placeholder={schema_version:1,kind:"storyboard",phase_id:"phase_required"};
 const policy=defaultProductionPhasePolicy(),canonical={schema_version:1 as const,task_id:"task_required",pipeline_id:"standard" as const,context:{},title:prepared.brief.title,objective:prepared.brief.objective,output:prepared.brief.output,narration_requested:false,shots:prepared.shots.map((shot,index)=>({id:shot.id,text:index===0?spoken:shot.intent,duration_frames:shot.duration_frames,...(index===0?{visual_intent:visual,visual_requirement:{motion:"required" as const,description:visual},visual_motion:{kind:"native_video" as const}}:{})}))};
 const plan=buildProductionPlan({phase_id:"phase_required",request_digest:digest("request"),checkpoint_digest:digest("checkpoint"),canonical,prepared,current:prepared,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:digest("request"),policy_digest:digest(policy),draft_digest:digest(prepared),targets:productionPhaseTargets(prepared)},parent_allowance_digest:digest("allowance"),feedback_event_ids:[]},digest);
 const raw=structuredClone(prepared);raw.shots[0]!.intent=spoken;
 const image=raw.artifacts[0]!;if(image.kind!=="image")throw Error("image fixture required");
 if(kind!=="labelled storyboard")delete image.placeholder;
 if(kind!=="ordinary still"&&kind!=="moving still"){raw.artifacts[0]={...image,kind:"video",content:{...image.content,kind:"video"}};raw.shots[0]!.visual_motion={kind:"native_video"};}
 if(kind==="moving still")raw.shots[0]!.visual_motion={kind:"image_pan_zoom",interpolation:"linear",from:{center_x:0.5,center_y:0.5,zoom:1},to:{center_x:0.5,center_y:0.5,zoom:1.15}};
 const {finalProductionWork}=await import("../src/final-production-work.js");
 if(kind==="real video")expect(finalProductionWork(raw,plan).shots[0]).toMatchObject({intent:visual,visual_requirement:{motion:"required",description:visual},visual_motion:{kind:"native_video"}});
 else expect(()=>finalProductionWork(raw,plan)).toThrow();
 expect(prepared.shots[0]!.visual_requirement).toBeUndefined();expect(canonical.shots[0]!.text).toBe(spoken);
});

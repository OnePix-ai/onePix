import { expect,it } from "vitest";
import * as app from "../src/creation/index.js";
import { creationFixture } from "./creation-fixture.js";
import { createHash } from "node:crypto";
const digest=(value:unknown)=>createHash("sha256").update(app.canonicalCreationValue(value)).digest("hex");
it("seals exact confirmed generation text and timing while retaining immutable source context and refusing outside targets",()=>{
 const document=creationFixture(),original=structuredClone(document),policy=app.defaultProductionPhasePolicy(),request_digest="a".repeat(64),checkpoint_digest="b".repeat(64);
 const canonical={schema_version:1 as const,task_id:"task_phase",pipeline_id:"standard" as const,context:{input:{text:"Original request"}},title:original.brief.title,objective:original.brief.objective,output:original.brief.output,narration_requested:true,shots:original.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames}))};
 const seal=app.productionPhaseTargetSealSchema.parse({schema_version:1,selector:policy.automatic_repair.target_selector,request_digest,policy_digest:digest(policy),draft_digest:digest(original),targets:app.productionPhaseTargets(original)});
 document.revision=1;document.shots[0]!.intent="Changed visual intent";Object.assign(document.shots[0]!,{narration:{schema_version:1,parts:["Confirmed updated narration"]}});
 const api=app as unknown as {buildProductionPlan:(input:unknown,digest:(value:unknown)=>string)=>{effective:typeof canonical;work:{digest:string}}};
 expect(api.buildProductionPlan).toBeTypeOf("function");
 const input={phase_id:"phase_original",request_digest,checkpoint_digest,canonical,prepared:original,current:document,policy,target_seal:seal,parent_allowance_digest:"c".repeat(64),feedback_event_ids:["feedback_original"]};
 const plan=api.buildProductionPlan(input,digest);expect(plan.effective.shots[0]!.text).toBe("Confirmed updated narration");expect(plan.effective.context).toEqual(canonical.context);expect(plan.work.digest).toBe(digest(document));expect(canonical.shots[0]!.text).toBe("A scene");
 const wrong=structuredClone(document);wrong.shots[0]!.id="outside";wrong.timeline.clips[0]!.shot_id="outside";wrong.resource_bindings[0]!.target_shot_id="outside";
 expect(()=>api.buildProductionPlan({...input,current:wrong},digest)).toThrow(/target/u);
 expect(()=>api.buildProductionPlan({...input,feedback_event_ids:[]},digest)).toThrow(/feedback/u);
});

it("does not turn local feedback authority into permission to replace resource pins",()=>{
 const prepared=creationFixture(),current=structuredClone(prepared),policy=app.defaultProductionPhasePolicy(),request_digest=digest("request"),canonical={schema_version:1 as const,task_id:"task_phase",pipeline_id:"standard" as const,context:{input:{text:"Original"}},title:prepared.brief.title,objective:prepared.brief.objective,output:prepared.brief.output,narration_requested:false,shots:prepared.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames}))};
 current.revision++;current.resource_bindings[0]!.ref.revision++;
 expect(()=>app.buildProductionPlan({phase_id:"phase",request_digest,checkpoint_digest:digest("checkpoint"),canonical,prepared,current,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest,policy_digest:digest(policy),draft_digest:digest(prepared),targets:app.productionPhaseTargets(prepared)},parent_allowance_digest:digest("allowance"),feedback_event_ids:["actual_user"]},digest)).toThrow(/resource/u);
});

it("validates feedback preview projection without sealing production or changing original candidates",()=>{
 const prepared=creationFixture(),current=structuredClone(prepared),policy=app.defaultProductionPhasePolicy(),request_digest=digest("request"),canonical={schema_version:1 as const,task_id:"task_phase",pipeline_id:"standard" as const,context:{},title:prepared.brief.title,objective:prepared.brief.objective,output:prepared.brief.output,narration_requested:false,shots:prepared.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames}))};
 current.revision++;current.shots[2]!.intent="A more concise scene";
 const input={request_digest,canonical,prepared,current,policy,target_seal:{schema_version:1 as const,selector:policy.automatic_repair.target_selector,request_digest,policy_digest:digest(policy),draft_digest:digest(prepared),targets:app.productionPhaseTargets(prepared)},feedback_event_ids:["actual_user"]};
 const validate=(app as unknown as {validateProductionProjection:(input:unknown,digest:(v:unknown)=>string)=>unknown}).validateProductionProjection;
 expect(validate).toBeTypeOf("function");expect(validate(input,digest)).toMatchObject({effective:{shots:[{id:"shot_1"},{id:"shot_2"},{text:"A scene",visual_prompt:"A more concise scene"}]}});
 current.shots[0]!.candidates=[current.shots[0]!.selected_visual!];
 expect(()=>validate(input,digest)).toThrow("candidate_pins_changed");
});

it("does not use local feedback to change original continuity pins or shot associations",()=>{
 const prepared=creationFixture();prepared.continuity={schema_version:1,visual_pins:[{id:"hero",kind:"character",artifact:{id:"image_a",revision:0},locked:false}],voice_pins:[]};prepared.shots[0]!.continuity={visuals:[{pin_id:"hero",role:"reference_image"}]};
 const policy=app.defaultProductionPhasePolicy(),request_digest=digest("request"),canonical={schema_version:1 as const,task_id:"task_phase",pipeline_id:"standard" as const,context:{},title:prepared.brief.title,objective:prepared.brief.objective,output:prepared.brief.output,narration_requested:false,shots:prepared.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames}))};
 for(const mutation of ["pin","role"]){const current=structuredClone(prepared);current.revision++;if(mutation==="pin")current.continuity!.visual_pins[0]!.artifact={id:"image_b",revision:0};else current.shots[0]!.continuity!.visuals[0]!.role="first_frame";
 expect(()=>app.buildProductionPlan({phase_id:"phase",request_digest,checkpoint_digest:digest("checkpoint"),canonical,prepared,current,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest,policy_digest:digest(policy),draft_digest:digest(prepared),targets:app.productionPhaseTargets(prepared)},parent_allowance_digest:digest("allowance"),feedback_event_ids:["actual_user"]},digest)).toThrow(/continuity/u);}
});

it.each(["intent","caption","explicit","locked"])("keeps original narration distinct from %s feedback",mode=>{
 const prepared=creationFixture(),current=structuredClone(prepared),policy=app.defaultProductionPhasePolicy(),request_digest=digest("request");
 const canonical={schema_version:1 as const,task_id:"task_phase",pipeline_id:"asset-based" as const,context:{},title:prepared.brief.title,objective:prepared.brief.objective,output:prepared.brief.output,narration_requested:true,shots:prepared.shots.map(shot=>({id:shot.id,text:"First. Second.",narration:{schema_version:1,parts:["First.","Second."]},duration_frames:shot.duration_frames}))};
 prepared.shots[0]!.caption="Original subtitles";current.shots[0]!.caption="Original subtitles";current.revision++;if(mode==="intent")current.shots[0]!.intent="New visual";else if(mode==="caption")current.shots[0]!.caption="Only subtitles";else Object.assign(current.shots[0]!,{narration:{schema_version:1,parts:["Explicit replacement.","Last part."]}});
 if(mode==="locked") {const audio={...prepared.artifacts[0]!,id:"original_audio",kind:"audio" as const,content:{...prepared.artifacts[0]!.content as object,kind:"audio"}};prepared.artifacts.push(audio as never);current.artifacts.push(audio as never);const track={id:"locked_narration",role:"narration" as const,locked:true,clips:[{id:"locked_clip",artifact:{id:"original_audio",revision:0},start_frame:0,duration_frames:200,source_in_frame:0,gain:1}]};prepared.audio_tracks.push(track);current.audio_tracks.push(track);}
 const input={phase_id:"phase",request_digest,checkpoint_digest:digest("checkpoint"),canonical,prepared,current,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest,policy_digest:digest(policy),draft_digest:digest(prepared),targets:app.productionPhaseTargets(prepared)},parent_allowance_digest:digest("allowance"),feedback_event_ids:["actual_user"]};
 if(mode==="locked")expect(()=>app.buildProductionPlan(input as never,digest)).toThrow(/locked|INVALID_STATE/);
 else{const plan=app.buildProductionPlan(input as never,digest);expect(plan.effective.shots[0]).toMatchObject({text:mode==="explicit"?"Explicit replacement. Last part.":"First. Second.",narration:{schema_version:1,parts:mode==="explicit"?["Explicit replacement.","Last part."]:["First.","Second."]}});}
});


it.each([false,true])("keeps rough-cut still motion separate from canonical final video strategy (explicit=%s)",explicit=>{
 const prepared=creationFixture();prepared.shots[0]!.visual_motion={kind:"still"};
 const policy=app.defaultProductionPhasePolicy(),request_digest=digest("request"),canonical={schema_version:1 as const,task_id:"task_phase",pipeline_id:"asset-based" as const,context:{},title:prepared.brief.title,objective:prepared.brief.objective,output:prepared.brief.output,narration_requested:false,shots:prepared.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames,...(explicit?{visual_motion:{kind:"native_video" as const}}:{})}))};
 const plan=app.buildProductionPlan({phase_id:"phase",request_digest,checkpoint_digest:digest("checkpoint"),canonical,prepared,current:prepared,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest,policy_digest:digest(policy),draft_digest:digest(prepared),targets:app.productionPhaseTargets(prepared)},parent_allowance_digest:digest("allowance"),feedback_event_ids:[]},digest);
 expect(plan.effective.shots[0]!.visual_motion).toEqual(explicit?{kind:"native_video"}:undefined);
 expect(prepared.shots[0]!.visual_motion).toEqual({kind:"still"});
});

it("keeps short-drama visual directions separate from canonical spoken dialogue during phase projection",()=>{
 const prepared=creationFixture(),current=structuredClone(prepared),policy=app.defaultProductionPhasePolicy(),request_digest=digest("drama-request"),canonical={schema_version:1 as const,task_id:"task_drama",pipeline_id:"short-drama" as const,context:{},title:prepared.brief.title,objective:prepared.brief.objective,output:prepared.brief.output,narration_requested:false,shots:prepared.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames}))},result=app.buildProductionPlan({phase_id:"phase_drama",request_digest,checkpoint_digest:digest("checkpoint"),canonical,prepared,current,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest,policy_digest:digest(policy),draft_digest:digest(prepared),targets:app.productionPhaseTargets(prepared)},parent_allowance_digest:digest("allowance"),feedback_event_ids:[]},digest);expect(result.effective.shots.every(shot=>shot.narration===undefined)).toBe(true);expect(result.effective.narration_requested).toBe(false);
});

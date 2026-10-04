import {templateBundleRefSchema} from "@onepix/domain";
import {createHash} from "node:crypto";
import {expect,it} from "vitest";
import {buildProductionPlan,canonicalCreationValue,defaultProductionPhasePolicy,productionPhaseTargets,createStandardInput} from "@onepix/application";
import {creationFixture} from "../../application/test/creation-fixture.js";
import * as module from "../src/production-plan.js";
const hash=(v:unknown)=>createHash("sha256").update(canonicalCreationValue(v)).digest("hex");
it("projects confirmed generation narration and visual prompt without changing original request input or source checkpoint context",async()=>{
 const prepared=creationFixture(),current=structuredClone(prepared),policy=defaultProductionPhasePolicy();current.revision=1;current.shots[0]!.intent="Confirmed first scene";
 const canonical={schema_version:1 as const,task_id:"task_original",pipeline_id:"standard" as const,context:{input:{text:"Original"}},title:prepared.brief.title,objective:prepared.brief.objective,output:prepared.brief.output,narration_requested:true,shots:prepared.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames,visual_prompt:"Original visual"}))};
 const plan=buildProductionPlan({phase_id:"phase_original",request_digest:hash("request"),checkpoint_digest:hash("checkpoint"),canonical,prepared,current,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:hash("request"),policy_digest:hash(policy),draft_digest:hash(prepared),targets:productionPhaseTargets(prepared)},parent_allowance_digest:hash("allowance"),feedback_event_ids:["actual_feedback"]},hash);
 const context={schema_version:1,task_id:"task_original",input:createStandardInput({schema_version:2,mode:"fixed",text:"Original text",visual:{mode:"none"},speech:{mode:"direct",selection:{profile_id:"provider_profile_01k00000000000000000000001",provider_id:"shared-provider",model_id:"speech"}},text_selection:{profile_id:"provider_profile_01k00000000000000000000001",provider_id:"shared-provider",model_id:"text"},authoring:{schema_version:1,narration:true,visual_kind:"graphic",output:prepared.brief.output,shots:prepared.shots.map(shot=>({id:shot.id,visual_kind:"graphic" as const,duration_frames:shot.duration_frames}))}},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.1080x1920.image-default",version:"1.0.0",digest:"a".repeat(64)})}),title:"Original",narrations:prepared.shots.map(s=>s.intent),visual_prompts:prepared.shots.map(()=>"Original visual"),storyboard:{frames:prepared.shots.map((s,index)=>({index,narration:s.intent,image_prompt:"Original visual"}))}};
 const result=module.applyProductionPlan("standard",context as never,plan);
 let materialized:unknown;
 const services={composition:{compose:async()=>{throw Error("unused");},materialize:async(request:unknown,_signal:AbortSignal)=>{materialized=request;return {} as never;}}};
 const actual=module.productionSourceServices(services,context as never,plan);
 await actual.composition!.materialize!({task_id:"task_original",pipeline_id:"standard",context:result,kind:"audio",source:{kind:"task-resource",ref:{schema_version:1,id:`res_${"a".repeat(26)}`,task_id:"task_original",digest:"a".repeat(64)}}},new AbortController().signal);
 expect(materialized).toMatchObject({context,production_plan:plan});
 expect(result.input).toEqual(context.input);expect(result.production_source_context).toEqual(context);expect(result.narrations[0]).toBe("A scene");expect(result.storyboard!.frames[0]!.narration).toBe("A scene");expect(result.storyboard!.frames[0]!.image_prompt).toContain("Confirmed first scene");expect(result.production_plan).toEqual(plan);expect(context.narrations[0]).toBe("A scene");
});

it("passes only the sealed same-target candidate to actual producer authoring and preserves other generation strategies",async()=>{
 const {resolvePipelineAuthoringPlan}=await import("../src/authoring-plan.js"),prepared=creationFixture(),current=structuredClone(prepared),policy=defaultProductionPhasePolicy();current.revision++;current.shots[0]!.selected_visual={id:"image_b",revision:0};current.timeline.clips[0]!.artifact={id:"image_b",revision:0};
 const canonical={schema_version:1 as const,task_id:"task_original",pipeline_id:"standard" as const,context:{},title:prepared.brief.title,objective:prepared.brief.objective,output:prepared.brief.output,narration_requested:false,shots:prepared.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames}))};
 const plan=buildProductionPlan({phase_id:"phase_original",request_digest:hash("request"),checkpoint_digest:hash("checkpoint"),canonical,prepared,current,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:hash("request"),policy_digest:hash(policy),draft_digest:hash(prepared),targets:productionPhaseTargets(prepared)},parent_allowance_digest:hash("allowance"),feedback_event_ids:["actual_feedback"]},hash);
 const original=resolvePipelineAuthoringPlan({count:3,fps:30,title:prepared.brief.title,authoring:{schema_version:1,narration:false,visual_kind:"image",output:prepared.brief.output,shots:prepared.shots.map(shot=>({id:shot.id,visual_kind:"image",duration_frames:shot.duration_frames}))}});
 const result=module.effectiveAuthoringPlan(original,plan);expect(result.shots[0]).toMatchObject({source_work:{id:"image_b",revision:0},visual_kind:"image"});expect(result.shots[1]!.source_work).toBeUndefined();expect(original.shots[0]!.source_work).toBeUndefined();
});

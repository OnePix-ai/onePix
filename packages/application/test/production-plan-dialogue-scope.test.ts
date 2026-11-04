import {createHash} from "node:crypto";
import {expect,it} from "vitest";
import {creationQualityReportSchema,videoCreationDocumentSchema} from "@onepix/domain";
import {buildProductionPlan,canonicalCreationValue,CreationSessionService,defaultProductionPhasePolicy,productionPhaseTargets,type CreationSessionStore,type CreationStateV2} from "../src/creation/index.js";
import {CreationRepairService} from "../src/creation/repair-service.js";
import {productionFixture} from "./production-snapshot-fixture.js";
const digest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
function fixture(){
 const source=productionFixture(),prepared=source.document,shot=prepared.shots[0]!;
 shot.performance={...source.performances[0]!,dialogue_cues:[{utterance_id:"line_1",delivery:"narration"},{utterance_id:"line_2",delivery:"narration"}]};
 shot.dialogue_captions={schema_version:1,cues:[{utterance_id:"line_1",text:"Example caption",start_frame:0,duration_frames:10,text_source:"screenplay",timing_source:"clock"},{utterance_id:"line_2",text:"",start_frame:20,duration_frames:10,text_source:"screenplay",timing_source:"clock"}]};
 videoCreationDocumentSchema.parse(prepared);
 const current=structuredClone(prepared);current.revision++;
 const policy=defaultProductionPhasePolicy(),request_digest=digest("original-request"),canonical={schema_version:1 as const,task_id:source.task_id,pipeline_id:"short-drama" as const,context:{},title:prepared.brief.title,objective:prepared.brief.objective,output:prepared.brief.output,narration_requested:false,shots:prepared.shots.map(row=>({id:row.id,text:row.intent,duration_frames:row.duration_frames}))};
 const input=()=>({phase_id:"original_phase",request_digest,checkpoint_digest:digest("checkpoint"),canonical,prepared,current,policy,target_seal:{schema_version:1 as const,selector:policy.automatic_repair.target_selector,request_digest,policy_digest:digest(policy),draft_digest:digest(prepared),targets:productionPhaseTargets(prepared)},parent_allowance_digest:digest("original-allowance"),feedback_event_ids:["original_feedback"]});
 return{prepared,current,policy,input,cue:current.shots[0]!.dialogue_captions!.cues[0]!};
}
it("seals stable dialogue identities including empty original cues",()=>{
 const f=fixture();expect(productionPhaseTargets(f.prepared).filter(row=>row.kind==="cue")).toEqual([{kind:"cue",id:"dialogue:line_1"},{kind:"cue",id:"dialogue:line_2"}]);
});
it.each(["text","text_source","timing","timing_source"] as const)("refuses excluded dialogue %s changes",kind=>{
 const f=fixture();f.policy.automatic_repair.remedies=[];
 if(kind==="text")f.cue.text="Corrected copy";if(kind==="text_source")f.cue.text_source="custom";
 if(kind==="timing")f.cue.duration_frames=9;if(kind==="timing_source")f.cue.timing_source="custom";
 expect(()=>buildProductionPlan(f.input(),digest)).toThrow(kind.startsWith("text")?"production_plan_text_not_admitted":"production_plan_timing_not_admitted");
});
it.each(["text","timing"] as const)("admits only the original dialogue cue's granted %s edit",kind=>{
 const f=fixture();f.policy.automatic_repair.remedies=[kind];
 if(kind==="text"){f.cue.text="Corrected copy";f.cue.text_source="custom";}else{f.cue.duration_frames=9;f.cue.timing_source="custom";}
 const original=structuredClone(f.prepared),plan=buildProductionPlan(f.input(),digest);
 expect(plan.document.shots[0]!.dialogue_captions!.cues[0]).toEqual(f.cue);expect(f.prepared).toEqual(original);
 const outside=structuredClone(f.input());outside.target_seal.targets=outside.target_seal.targets.filter(row=>row.id!=="dialogue:line_1");
 expect(()=>buildProductionPlan(outside,digest)).toThrow("production_plan_original_target_seal_mismatch");
 if(kind==="text")f.cue.timing_source="custom";else f.cue.text_source="custom";
 expect(()=>buildProductionPlan(f.input(),digest)).toThrow(kind==="text"?"production_plan_timing_not_admitted":"production_plan_text_not_admitted");
});
it.each(["text","timing"] as const)("refuses self-asserted automatic dialogue %s provenance despite the corresponding grant",kind=>{
 const f=fixture();f.policy.automatic_repair.remedies=[kind];
 if(kind==="text")f.cue.text="Changed text still claiming screenplay authority";else f.cue.duration_frames=9;
 expect(()=>buildProductionPlan(f.input(),digest)).toThrow(kind==="text"?"production_plan_dialogue_text_provenance_changed":"production_plan_dialogue_timing_provenance_changed");
});
it.each(["text","timing"] as const)("refuses reclaiming automatic dialogue %s authority from a prepared custom cue",kind=>{
 const f=fixture();f.policy.automatic_repair.remedies=[kind];
 if(kind==="text")f.prepared.shots[0]!.dialogue_captions!.cues[0]!.text_source="custom";else f.prepared.shots[0]!.dialogue_captions!.cues[0]!.timing_source="custom";
 expect(()=>buildProductionPlan(f.input(),digest)).toThrow(kind==="text"?"production_plan_dialogue_text_provenance_changed":"production_plan_dialogue_timing_provenance_changed");
});
it("retains unchanged prepared automatic dialogue authority without a remedy grant",()=>{
 const f=fixture();f.policy.automatic_repair.remedies=[];
 const plan=buildProductionPlan({...f.input(),feedback_event_ids:[]},digest);expect(plan.document.shots[0]!.dialogue_captions).toEqual(f.prepared.shots[0]!.dialogue_captions);
});
it.each(["remove","reorder","identity","move"] as const)("keeps original dialogue coverage against %s even with all repair classes",kind=>{
 const f=fixture(),shot=f.current.shots[0]!,captions=shot.dialogue_captions!,performance=shot.performance!;
 if(kind==="remove"){captions.cues.pop();performance.dialogue_cues.pop();}
 if(kind==="reorder"){captions.cues.reverse();performance.dialogue_cues.reverse();captions.cues.forEach((cue,i)=>{cue.start_frame=i*20;});}
 if(kind==="identity"){captions.cues[0]!.utterance_id="outside";performance.dialogue_cues[0]!.utterance_id="outside";}
 if(kind==="move"){const next=f.current.shots[1]!;next.performance={...performance,shot_id:next.id};next.dialogue_captions=captions;delete shot.performance;delete shot.dialogue_captions;}
 expect(()=>buildProductionPlan(f.input(),digest)).toThrow(/target_expansion_denied|dialogue.*changed/);
});
it("preserves the original caption lock for dialogue edits and lock removal",()=>{
 const f=fixture();f.prepared.shots[0]!.locked.caption=true;f.current.shots[0]!.locked.caption=true;f.cue.text="Corrected copy";
 expect(()=>buildProductionPlan(f.input(),digest)).toThrow(/locked|proposal_invalid|INVALID_STATE/);
 f.current.shots[0]!.locked.caption=false;
 expect(()=>buildProductionPlan(f.input(),digest)).toThrow(/locked|proposal_invalid|INVALID_STATE/);
});
it("reserves an authorized cue repair from the original phase seal without expanding its grant",async()=>{
 const f=fixture(),session=`task_session_${"a".repeat(26)}`,now=new Date("2026-11-05T00:00:00Z");let state:CreationStateV2|undefined;
 const store:CreationSessionStore={get:async()=>structuredClone(state),getDocument:async()=>state?.document,save:async(next,expected)=>{if((state?.revision??null)!==expected)return false;state=structuredClone(next);return true;}};
 await new CreationSessionService({store,clock:{now:()=>now}}).create({task_session_id:session,scope:"global",document:f.prepared,execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:0},resource_catalog_revision:0});
 const allowance={schema_version:1 as const,owner_id:digest("original_pool"),version:0,max_calls:2,max_cost_microunits:0};state!.parent_allowance=allowance;
 const target={kind:"cue" as const,id:"dialogue:line_1"},report=creationQualityReportSchema.parse({subject:"video",schema_version:2,id:"quality_original",task_session_id:session,work:{id:f.prepared.id,revision:f.prepared.revision,digest:digest(f.prepared),render_input_digest:digest(f.prepared)},stage:"final",policy_version:"quality-v2",created_at:now.toISOString(),origin:{operation_id:"original",admission_digest:digest("admission"),receipt:{schema_version:1,id:`res_${"a".repeat(26)}`,task_id:"task_original",digest:digest("receipt")}},artifacts:[{schema_version:1,id:`art_${"a".repeat(26)}`,task_id:"task_original",kind:"video",digest:digest("output")}],findings:[{id:"placeholder",category:"placeholder-copy",source:"hard-check",status:"concern",targets:[target],evidence:[],coverage:{kind:"authored-text",expected_ids:[target.id],examined_ids:[target.id]},uncertainty:"limited",explanation:"Example copy",remedies:[{kind:"text",target,explanation:"Correct this cue",estimated_cost:{kind:"local"}}]}]});
 const service=new CreationRepairService({sessions:store,digest,clock:{now:()=>now},authority:{verify:async()=>({report,policy_digest:digest(f.policy),parent_allowance_id:allowance.owner_id,max_automatic_attempts:1,remedies:f.policy.automatic_repair.remedies,targets:f.input().target_seal.targets}),outcome:async()=>({status:"unknown"})}});
 const reserved=await service.reserve({task_session_id:session,expected_revision:state!.revision,operation_id:"repair_original_cue",action_id:"action_original_cue",report_id:report.id,finding_id:"placeholder",target,remedy:"text",mode:"automatic"},new AbortController().signal);
 expect(reserved.created).toBe(true);expect(reserved.attempt.request.target).toEqual(target);expect(state!.parent_allowance).toEqual(allowance);expect(state!.repair_attempts).toHaveLength(1);
});

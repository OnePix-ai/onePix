import {expect,it} from "vitest";
import {screenplaySchema} from "@onepix/domain";
import {applyStoryState,createStoryStateSnapshot} from "../src/series/story-state.js";
const unknown={status:"unknown" as const},known=(value:string|boolean|number)=>({status:"known" as const,value});
const script=(text:string,revision=0)=>screenplaySchema.parse({schema_version:1,id:"script",revision,language:"zh",roles:[{role_id:"A",name:"甲"},{role_id:"B",name:"乙"}],scenes:[{scene_id:"window",heading:"窗边",action:"两人相约",utterances:[{utterance_id:"line_A",role_id:"A",text,emotion:"平静",locked:true}]}]});
const state=()=>createStoryStateSnapshot({schema_version:1,series_id:"series_A",story_time:{anchor:"story_day_1",offset_minutes:0},facts:[{fact_id:"day",value:unknown},{fact_id:"time",value:unknown},{fact_id:"gate",value:unknown},{fact_id:"cancelled",value:known(false)}],knowledge:[],audience:[{fact_id:"gate",revealed:false}],entity_states:[]});
const change=(fact_id:string,value:string,quote:string)=>({kind:"fact" as const,fact_id,before:unknown,after:known(value),evidence:{scene_id:"window",kind:"utterance" as const,utterance_id:"line_A",start:0,end:quote.length,quote}});
it("updates identified entity properties with exact evidence and detects repeated property changes",async()=>{
 const initial=await createStoryStateSnapshot({...((await state()).content),entity_states:[{entity_id:"A",properties:[{property_id:"z_location",value:known("garden")},{property_id:"a_courage",value:known(false)}]}]});
 expect(initial.content.entity_states[0]!.properties.map(row=>row.property_id)).toEqual(["a_courage","z_location"]);
 const screenplay=script("我勇敢地走进花园。"),quote=screenplay.scenes[0]!.utterances[0]!.text,evidence=change("unused","unused",quote).evidence;
 const base={schema_version:1 as const,episode_id:"E1",input_state:initial,screenplay,requires:[]},delta={kind:"entity" as const,entity_id:"A",property_id:"a_courage",before:known(false),after:known(true),evidence};
 const result=await applyStoryState({...base,changes:[delta,{...delta,property_id:"map_found",before:unknown,after:known(true)}]});
 expect(result.output_state.content.entity_states[0]!.properties).toEqual([{property_id:"a_courage",value:known(true)},{property_id:"map_found",value:known(true)},{property_id:"z_location",value:known("garden")}]);
 await expect(applyStoryState({...base,changes:[delta,delta]})).rejects.toThrow("series_story_duplicate_change");
 await expect(applyStoryState({...base,changes:[{...delta,before:known(true)}]})).rejects.toThrow("series_story_conflict");
 await expect(createStoryStateSnapshot({...initial.content,entity_states:[{entity_id:"A",properties:[{property_id:"same",value:unknown},{property_id:"same",value:unknown}]}]})).rejects.toThrow("series_story_state_identity");
});
it("computes exact per-episode checkpoints and keeps machine time outside the story",async()=>{
 const initial=await state(),s1=script("我们明天见。"),e1=await applyStoryState({schema_version:1,episode_id:"E1",input_state:initial,screenplay:s1,changes:[change("day","tomorrow",s1.scenes[0]!.utterances[0]!.text)],requires:[]});
 const s2=script("明天九点见。",1),e2=await applyStoryState({schema_version:1,episode_id:"E2",input_state:e1.output_state,screenplay:s2,changes:[change("time","09:00",s2.scenes[0]!.utterances[0]!.text)],requires:[{kind:"fact",fact_id:"day",value:known("tomorrow")}]});
 const s3=script("在车站东门见。",2),e3=await applyStoryState({schema_version:1,episode_id:"E3",input_state:e2.output_state,screenplay:s3,changes:[change("gate","east",s3.scenes[0]!.utterances[0]!.text)],requires:[{kind:"fact",fact_id:"time",value:known("09:00")}]});
 expect(e2.input_state_digest).toBe(e1.output_state.digest);expect(e2.output_state.content.facts.find(row=>row.fact_id==="gate")!.value).toEqual(unknown);expect(e3.output_state.content.facts.find(row=>row.fact_id==="gate")!.value).toEqual(known("east"));expect(e3.output_state.content.story_time).toEqual(initial.content.story_time);expect(e3.output_state.content.facts.find(row=>row.fact_id==="cancelled")!.value).toEqual(known(false));expect(e3.output_state.content.audience[0]!.revealed).toBe(false);
 await expect(applyStoryState({schema_version:1,episode_id:"E2",input_state:initial,screenplay:s2,changes:[],requires:[{kind:"fact",fact_id:"day",value:known("tomorrow")}]})).rejects.toThrow("series_story_prerequisite");
});
it("wording changes retain state content but change the script commit evidence",async()=>{
 const initial=await state(),a=script("我们明天见。"),b=script("那就明天见吧。",1),run=(screenplay:ReturnType<typeof script>)=>applyStoryState({schema_version:1,episode_id:"E1",input_state:initial,screenplay,changes:[change("day","tomorrow",screenplay.scenes[0]!.utterances[0]!.text)],requires:[]}),originalCommit=await run(a),wordingOnlyCommit=await run(b);
 expect(wordingOnlyCommit.output_state.digest).toBe(originalCommit.output_state.digest);expect(wordingOnlyCommit.digest).not.toBe(originalCommit.digest);
});
it("rejects premature character knowledge, invented source spans and altered input state",async()=>{
 const initial=await state(),screenplay=script("我们明天见。"),evidence=change("day","tomorrow",screenplay.scenes[0]!.utterances[0]!.text).evidence,base={schema_version:1 as const,episode_id:"E1",input_state:initial,screenplay,requires:[]};
 await expect(applyStoryState({...base,changes:[{kind:"knowledge",entity_id:"B",fact_id:"gate",before:unknown,after:known("east"),evidence}]})).rejects.toThrow("series_story_knowledge_before_fact");
 await expect(applyStoryState({...base,changes:[{...change("day","tomorrow","伪造台词"),evidence:{...evidence,quote:"伪造台词"}}]})).rejects.toThrow("series_story_evidence");
 await expect(applyStoryState({...base,input_state:{...initial,digest:"f".repeat(64)},changes:[]})).rejects.toThrow("series_story_state_digest");
});
it("normalizes content ordering and rejects locked facts, duplicate changes and unproven reverse time",async()=>{
 const initial=await state(),reordered=await createStoryStateSnapshot({...initial.content,facts:[...initial.content.facts].reverse()});expect(reordered.digest).toBe(initial.digest);
 const screenplay=script("约定不变。"),quote=screenplay.scenes[0]!.utterances[0]!.text,base={schema_version:1 as const,episode_id:"E1",input_state:initial,screenplay,requires:[]},delta=change("day","tomorrow",quote);
 await expect(applyStoryState({...base,changes:[delta,delta]})).rejects.toThrow("series_story_duplicate_change");
 const locked=await createStoryStateSnapshot({...initial.content,facts:initial.content.facts.map(row=>row.fact_id==="day"?{...row,locked:true}:row)});await expect(applyStoryState({...base,input_state:locked,changes:[delta]})).rejects.toThrow("series_story_conflict");
 await expect(applyStoryState({...base,changes:[{kind:"time",before:initial.content.story_time,after:{anchor:"story_day_1",offset_minutes:-1},evidence:delta.evidence}]})).rejects.toThrow("series_story_time_relation_required");
 await expect(applyStoryState({...base,changes:[{kind:"audience",fact_id:"gate",before:false,after:true,evidence:delta.evidence}]})).rejects.toThrow("series_story_reveal_before_fact");
});

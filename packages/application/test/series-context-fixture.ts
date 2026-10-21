import {resourceRefSchema,seriesBibleSchema,episodeOutlineSchema} from "@onepix/domain";
import {createStoryStateSnapshot} from "../src/series/story-state.js";
export async function seriesContextFixture(){
 const resource=resourceRefSchema.parse({schema_version:1,task_id:`task_${"s".repeat(26)}`,id:`res_${"r".repeat(26)}`,digest:"a".repeat(64)}),text="我们约定明天见。\n未来地点是车站东门。\nROOT_TRANSCRIPT_SENTINEL";
 const state=await createStoryStateSnapshot({schema_version:1,series_id:"series_A",story_time:{anchor:"day_1",offset_minutes:0},facts:[{fact_id:"day",value:{status:"known",value:"明天"}},{fact_id:"gate",value:{status:"unknown"}}],knowledge:[{entity_id:"A",fact_id:"day",value:{status:"known",value:"明天"}}],audience:[],entity_states:[]});
 const bible=seriesBibleSchema.parse({schema_version:1,series_id:"series_A",revision:0,premise:"两名成年人约定见面",rules:[{id:"rule_A",text:"同一场景",locked:true}],entities:[{entity_id:"A",name:"甲",category:"human",aliases:[]},{entity_id:"B",name:"乙",category:"human",aliases:[]}]});
 const outline=episodeOutlineSchema.parse({schema_version:1,series_id:"series_A",episode_id:"E2",revision:0,objective:"确定见面时间",beats:["约定九点"],required_facts:["day"],forbidden_reveals:["gate"],predecessor_episode_id:"E1",input_state_digest:state.digest});
 return{resource,state,input:{schema_version:1 as const,bible,outline,input_state:state,entity_ids:["A","B"],rule_ids:["rule_A"],source_spans:[{id:"promise",resource,text,start:0,end:8,episode_ids:["E2"],fact_ids:["day"]},{id:"future_gate",resource,text,start:9,end:19,episode_ids:["E3"],fact_ids:["gate"]}],selected_source_span_ids:["promise"]}};
}

import {expect,it} from "vitest";
import {seriesManifestSchema,seriesBibleSchema,storyValueSchema} from "../src/series.js";
const episodes=[1,2,3].map(n=>({episode_id:`episode_${n}`,display_number:n,title:`第${n}集`}));
const manifest={schema_version:1,series_id:"series_A",project_id:`project_${"p".repeat(26)}`,revision:0,title:"约定",groups:[{group_id:"chapter_A",title:"相约"}],episodes,order:episodes.map(row=>row.episode_id)};
it("stable_ids_and_per_episode_checkpoints_survive_renumbering",()=>{
 const original=seriesManifestSchema.parse(manifest),renamed=seriesManifestSchema.parse({...manifest,title:"改名",episodes:episodes.map(row=>({...row,display_number:row.display_number+10,title:"新标题",group_id:"chapter_A"}))});
 expect(renamed.episodes.map(row=>row.episode_id)).toEqual(original.episodes.map(row=>row.episode_id));expect(seriesManifestSchema.parse({...manifest,series_id:"series_B"}).project_id).toBe(original.project_id);
 for(const count of [0,13])expect(seriesManifestSchema.safeParse({...manifest,episodes:Array.from({length:count},(_,n)=>({episode_id:`e${n}`,display_number:n+1,title:"集"})),order:Array.from({length:count},(_,n)=>`e${n}`)}).success).toBe(false);
 expect(seriesManifestSchema.safeParse({...manifest,order:["episode_1","episode_1","episode_3"]}).success).toBe(false);
 const bible=seriesBibleSchema.parse({schema_version:1,series_id:"series_A",revision:0,premise:"两个人的约定",rules:[],entities:[{entity_id:"cup_A",name:"杯子",category:"object",aliases:["杯子"]},{entity_id:"cup_B",name:"杯子",category:"object",aliases:["杯子"]}]});expect(bible.entities).toHaveLength(2);
 expect(storyValueSchema.parse({status:"unknown"})).not.toEqual(storyValueSchema.parse({status:"known",value:false}));
});

import {expect,it} from "vitest";
import {resourceRefSchema} from "@onepix/domain";
import {mapScreenplaySources} from "../src/index.js";
const source=resourceRefSchema.parse({schema_version:1 as const,id:`res_${"s".repeat(26)}`,task_id:`task_${"t".repeat(26)}`,digest:"a".repeat(64)});
const script=()=>({schema_version:1 as const,id:"episode_one",revision:1,language:"zh-CN",roles:[{role_id:"a",name:"甲"},{role_id:"b",name:"乙"}],scenes:[{scene_id:"window",heading:"窗边桌子",action:"两人相对而坐",utterances:[{utterance_id:"line_a",role_id:"a",text:"钥匙在你那里吗？",emotion:"疑问",locked:true},{utterance_id:"line_b",role_id:"b",text:"在，我一直替你保管着。",emotion:"平静",locked:true}]}]});
function input(){const screenplay=script(),first=screenplay.scenes[0]!.utterances[0]!.text,second=screenplay.scenes[0]!.utterances[1]!.text;return{schema_version:1 as const,mode:"import" as const,screenplay,sources:[{id:"original_script",resource:source,text:`${first}\n${second}`}],mappings:[{utterance_id:"line_a",source_id:"original_script",start:0,end:first.length,paragraph:1},{utterance_id:"line_b",source_id:"original_script",start:first.length+1,end:first.length+1+second.length,paragraph:2}]};}
it("preserves locked imported lines and stable source locations",()=>{
 const original=input(),mapped=mapScreenplaySources(original);
 expect(mapped.utterances.map(row=>row.utterance_id)).toEqual(["line_a","line_b"]);expect(mapped.utterances[1]).toMatchObject({scene_id:"window",locked:true,source:{resource:source,paragraph:2}});
 expect("text" in mapped.utterances[0]!).toBe(false);
 original.screenplay.scenes[0]!.utterances[0]!.text="改写锁定台词";
 expect(()=>mapScreenplaySources({...original,mode:"adapt",previous:mapped})).toThrow("screenplay_locked_source_changed");
});
it("adaptation can change unlocked prose but import cannot silently rewrite source lines",()=>{
 const original=input();original.screenplay.scenes[0]!.utterances[0]!.locked=false;original.screenplay.scenes[0]!.utterances[0]!.text="你带钥匙了吗？";
 expect(()=>mapScreenplaySources(original)).toThrow();expect(mapScreenplaySources({...original,mode:"adapt"}).mode).toBe("adapt");
});

it("does not invent paragraph or page locations from caller-supplied numbers",()=>{
 const original=input();original.mappings[0]!.paragraph=99;
 expect(()=>mapScreenplaySources(original)).toThrow("screenplay_source_location_invalid");
});

it("silent scenes require an explicit source anchor instead of an invented role",()=>{
 const original=input();original.screenplay.roles=[];original.screenplay.scenes[0]!.utterances=[];original.mappings=[];
 const partial=mapScreenplaySources(original);expect(partial.complete).toBe(false);expect(partial.unmapped_targets).toEqual([{kind:"scene",target_id:"window"}]);
 const complete=mapScreenplaySources({...original,anchors:[{kind:"scene",target_id:"window",source_id:"original_script",start:0,end:original.sources[0]!.text.indexOf("\n"),paragraph:1}]});
 expect(complete.complete).toBe(true);expect(complete.anchors.some(anchor=>anchor.kind==="episode")).toBe(true);expect(complete.utterances).toEqual([]);
});

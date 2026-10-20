import {expect,it} from "vitest";
import {screenplaySchema} from "../src/index.js";
export const screenplayFixture=()=>({schema_version:1 as const,id:"episode_one",revision:1,language:"zh-CN",roles:[{role_id:"a",name:"甲"},{role_id:"b",name:"乙"}],scenes:[{scene_id:"window",heading:"窗边桌子",action:"两人相对而坐",utterances:[{utterance_id:"line_a",role_id:"a",text:"钥匙在你那里吗？",emotion:"疑问",locked:true},{utterance_id:"line_b",role_id:"b",text:"在，我一直替你保管着。",emotion:"平静",locked:true}]}]});
it("canonical screenplay owns ordered lines independently of generated speech",()=>{
 const script=screenplaySchema.parse(screenplayFixture());expect(script.scenes[0]?.utterances.map(line=>line.utterance_id)).toEqual(["line_a","line_b"]);
 expect(screenplaySchema.safeParse({...script,scenes:[{...script.scenes[0],utterances:[{...script.scenes[0]!.utterances[0],audio:{status:"generated"}}]}]}).success).toBe(false);
});
it.each(["duplicate_role","duplicate_line","unknown_role"])("rejects %s instead of merging story identities",fault=>{
 const script=screenplayFixture();if(fault==="duplicate_role")script.roles[1]!.role_id="a";
 if(fault==="duplicate_line")script.scenes[0]!.utterances[1]!.utterance_id="line_a";
 if(fault==="unknown_role")script.scenes[0]!.utterances[1]!.role_id="missing";
 expect(screenplaySchema.safeParse(script).success).toBe(false);
});

it("allows a silent scene without inventing a character or dialogue role",()=>{
 const screenplay=screenplayFixture();screenplay.roles=[];screenplay.scenes[0]!.utterances=[];
 expect(screenplaySchema.safeParse(screenplay).success).toBe(true);
});

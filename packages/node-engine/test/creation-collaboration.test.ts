import {teamEvidence} from "../src/internal/utility/task-session/creation-team-evidence.js";
import {expect,it} from "vitest";
import {addressedDecision, teamInput, parseAddress, roleGuidance, priorThread} from "../src/internal/utility/task-session/creation-team.js";
import type {CreationDecisionOptions} from "@onepix/agent-contracts";

it("keeps assignments inside their declared DSH roles and read scope",()=>{
 const input={roles:["director","screenwriter"],question:"Film"};
 for(const invalid of [
   {roles:["director","director"]},{roles:["director","editor","art","sound","critic","researcher"]},
   {roles:["director"],cross_review:true},{parallelism:4},{reply_to:"action"},
   {assignments:[{role:"director",task:"a"},{role:"director",task:"b"}]},
   {assignments:[{role:"librarian",task:"a"}]},
   ...["shell.run","diagnostics.read"].map(tool=>({assignments:[{role:"screenwriter",task:"a",tools:[tool]}]})),
 ]) expect(teamInput.safeParse({...input,...invalid}).success).toBe(false);
 expect(teamInput.safeParse({...input,cross_review:true,assignments:[{role:"director",task:"a",tools:["script.read"]}]}).success).toBe(true);
});

it("applies only the role's current active method pages and rejects trial guidance",()=>{
 const pages=[{ref:{kind:"skill",id:"film-directing"},text:"Block actors"},{ref:{kind:"skill",id:"screenwriting"},text:"Private writing note"},
   {ref:{kind:"skill",id:"film-directing"},trial_id:"trial_1",text:"Trial note"}] as unknown as CreationDecisionOptions["applied_resources"];
 expect(roleGuidance("director",pages)).toEqual({skill:"film-directing",method:"Block actors"});
 expect(roleGuidance("cinematographer",pages)).toEqual({});
});

it("follows only explicit, same-role ancestry and bounds private history",()=>{
 expect(parseAddress("@director#action_1 追问")).toEqual({role:"director",reply_to:"action_1",question:"追问"});
 expect(parseAddress("Quoted @director#action_1 追问")).toBeUndefined();
 expect(parseAddress("@other#action_1 追问")).toBeUndefined();
 const history=[
   {role:"director",action:"a",advice:"1"}, {role:"director",action:"b",advice:"2"},
   {role:"director",action:"b",advice:"2R"}, {role:"art",action:"b",advice:"3"}, {role:"director",action:"c",reply_to:"b",advice:"4"},
 ] as Parameters<typeof priorThread>[0];
 expect(priorThread(history,"director","c").map(s=>s.advice)).toEqual(["2","2R","4"]);
 expect(priorThread(history,"art","c")).toHaveLength(0);
});

it.each([[0,1],[1,0],[1,1]])("respects the outer decision and tool budget before scheduling an addressed follow-up (%i calls, %i tools)",async(calls,tools)=>{
 const journal={visit:async(_:string,visitor:(event:unknown)=>void)=>visitor({sequence:0,payload:{type:"collaboration.progress",action_event_id:"act",
   progress:{role:"director",status:"succeeded",advice:"Old note"}}})};
 const user={sequence:1,text:"@director#act Why?"};
 const turn={task_session_id:"id",current_user_request:user,remaining_model_calls:calls,remaining_tool_calls:tools,
   document:{brief:{language:"en"}},tools:[{tool:{id:"creation.review.delegate",version:"1.0.0"}}]};
 const result=await addressedDecision({journal} as never,turn as never);
 if(calls<1||!tools)expect(result).toMatchObject({type:"reply",planning_intent:"none"});
 else expect(result).toMatchObject({type:"command",tool:{id:"creation.review.delegate"},input:{roles:["director"],reply_to:"act"}});
});

it("projects authorized research and material evidence with useful sources and no private fields",async()=>{
 const entry={sessions:{get:async()=>({document:{revision:3,work_kind:"video",brief:{title:"Film",objective:"Outdoors"},shots:[]}})},
   journal:{visit:async()=>{}},dependencies:{}};
 const observed=(id:string,sequence:number,output:unknown)=>({tool:{id},source_event:{sequence},status:"succeeded",output});
 const observations=[
   observed("web.search",7,{results:[{title:"Forest",snippet:"Oak",canonical_url:"https://example.com?secret=abc"}]}),
   observed("web.fetch",9,{text:"Trees",title:"C:\\home\\hidden"}),
   observed("assets.query",10,{items:[{name:"Oak take",description:"/var/log/private",locator:"never"}]}),
   observed("creation.compute",11,{text:"Never include this"}),
 ];
 const data=await teamEvidence(entry as never,{action:{document_revision:3}} as never,{roles:["researcher"],question:"A"},
   {observations,inputs:{}} as never,new AbortController().signal);
 const research=data.read("research.read"),materials=data.read("materials.read");
 expect(research).toContain("Trees");
 expect(research).toContain("Oak");
 expect(materials).toContain("Oak take");
 for(const denied of ["never","private","hidden","example.com","Never include"])expect(research+materials).not.toContain(denied);
 expect(data.sources("research.read")).toEqual(["web.search:7","web.fetch:9"]);
 expect(data.sources("materials.read")).toContain("assets.query:10");
});
